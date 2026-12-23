import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ensureDependencies, parseArgs, signal, start } from '../lib/cli.mjs';

const BIN = fileURLToPath(new URL('../bin/local-wake-lock', import.meta.url));

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

let server;
let port;
const opened = [];

before(async () => {
  server = await start(0, { open: (url) => opened.push(url) });
  port = Number(new URL(server.url).port);
});
after(() => server.close());

function request(method, path, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path, headers }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (d) => (body += d));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

/** Open an SSE stream; `next()` resolves with the next event that carries data. */
async function openSse(path = '/events') {
  const controller = new AbortController();
  const res = await fetch(`http://127.0.0.1:${port}${path}`, { signal: controller.signal });
  assert.equal(res.headers.get('content-type'), 'text/event-stream; charset=utf-8');
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  return {
    async next() {
      for (;;) {
        const end = buffer.indexOf('\n\n');
        if (end < 0) {
          buffer += (await reader.read()).value;
          continue;
        }
        const block = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        const match = block.match(/^event: (.*)\ndata: (.*)$/);
        if (match) return { event: match[1], data: JSON.parse(match[2]) };
      }
    },
    close: () => controller.abort(),
  };
}

/** The state in /status, without the listener count that SSE events do not have. */
async function getState() {
  const { listeners, ...state } = JSON.parse((await request('GET', '/status')).body);
  assert.ok(Number.isSafeInteger(listeners));
  return state;
}

function runBin(...args) {
  return new Promise((resolve) => {
    const proc = spawn(process.execPath, [BIN, ...args]);
    let out = '';
    let err = '';
    proc.stdout.on('data', (d) => (out += d));
    proc.stderr.on('data', (d) => (err += d));
    proc.on('close', (code) => resolve({ code, out, err }));
  });
}

test('start opens the page once', () => {
  assert.deepEqual(opened, [server.url]);
});

test('reset reaches live and late subscribers as done, and repeats with a newer at', { timeout: 5000 }, async () => {
  const live = await openSse();
  assert.deepEqual(await live.next(), { event: 'status', data: { done: false, tickets: [] } });
  assert.equal((await request('GET', '/reset')).status, 204);
  const first = await live.next();
  assert.equal(first.event, 'done');
  assert.ok(Number.isSafeInteger(first.data.at));

  const late = await openSse();
  assert.deepEqual(await late.next(), first);
  assert.deepEqual(await getState(), first.data);

  await new Promise((resolve) => setTimeout(resolve, 5));
  await request('GET', '/reset');
  assert.ok((await live.next()).data.at > first.data.at);
  live.close();
  late.close();
});

test('done waits until every ticket is returned', { timeout: 5000 }, async () => {
  const state = getState;
  const live = await openSse();
  await live.next();
  const first = await request('GET', '/ticket');
  assert.equal(first.status, 200);
  assert.match(first.headers['content-type'], /^text\/plain/);
  assert.match(first.body, UUID);
  const second = await request('GET', '/ticket');
  assert.notEqual(second.body, first.body);
  assert.deepEqual((await live.next()).data.tickets.map(({ id }) => id), [first.body]);
  const both = await live.next();
  assert.equal(both.event, 'status');
  assert.deepEqual(both.data.tickets.map(({ id }) => id), [first.body, second.body]);
  assert.ok(both.data.tickets.every(({ at }) => Number.isSafeInteger(at)));

  for (const [path, status, text] of [
    ['/done', 400, /^Ticket required/],
    ['/done?ticket=', 400, /^Ticket required/],
    ['/done?ticket=nope', 404, /^Unknown ticket/],
  ]) {
    const res = await request('GET', path);
    assert.equal(res.status, status, path);
    assert.match(res.body, text, path);
    assert.deepEqual(await state(), both.data, path);
  }

  assert.equal((await request('GET', `/done?ticket=${first.body}`)).status, 204);
  assert.deepEqual((await live.next()).data, { done: false, tickets: [both.data.tickets[1]] });
  const repeated = await request('GET', `/done?ticket=${first.body}`);
  assert.equal(repeated.status, 200);
  assert.match(repeated.body, /already returned or cleared/);

  assert.equal((await request('GET', `/done?ticket=${second.body}`)).status, 204);
  const done = await live.next();
  assert.equal(done.event, 'done');
  assert.deepEqual(done.data.tickets, []);
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal((await request('GET', `/done?ticket=${second.body}`)).status, 200);
  assert.deepEqual(await state(), done.data, 'a repeated return is not a new done signal');

  assert.equal((await request('GET', '/done')).status, 400, 'also without tickets out');
  assert.deepEqual(await state(), done.data);

  const third = await request('GET', '/ticket');
  assert.equal((await state()).done, false);
  await request('GET', '/reset');
  const cleared = await state();
  assert.equal(cleared.done, true);
  assert.deepEqual(cleared.tickets, []);
  assert.equal((await request('GET', `/done?ticket=${third.body}`)).status, 200);
  assert.deepEqual(await state(), cleared, 'a cleared ticket is not a new done signal');
  live.close();
});

test('/status counts open /events streams', { timeout: 5000 }, async () => {
  const listeners = async () => JSON.parse((await request('GET', '/status')).body).listeners;
  const until = async (count) => {
    while ((await listeners()) !== count) await new Promise((resolve) => setTimeout(resolve, 5));
  };
  await until(0);
  const live = await openSse();
  await live.next();
  assert.equal(await listeners(), 1);
  live.close();
  await until(0);
});

test('pages, modules and the test page are served; nothing else is', async () => {
  const types = {
    '/': 'text/html', '/en/': 'text/html', '/zh/mini.html': 'text/html', '/script.js': 'javascript',
    '/lib/i18n.js': 'javascript', '/styles.css': 'text/css', '/favicon.svg': 'image/svg+xml', '/_test': 'text/html',
  };
  for (const [path, type] of Object.entries(types)) {
    const res = await request('GET', path);
    assert.equal(res.status, 200, path);
    assert.ok(res.headers['content-type'].includes(type), path);
  }
  assert.equal((await request('HEAD', '/en/')).body, '');
  assert.equal((await request('GET', '/missing.txt')).status, 404);
  const listing = await request('GET', '/assets/');
  assert.equal(listing.status, 403);
  assert.ok(!listing.body.includes('icons'), 'no directory listing');
  for (const evil of [
    '/../package.json', '/lib/../../package.json', '/%2e%2e/package.json', '/..%2fpackage.json',
    '/..%5cpackage.json', '/lib/..%5c..%5cpackage.json', '/%2e%2e%2fpackage.json', '/..%252fpackage.json', '/%00',
  ]) {
    const res = await request('GET', evil);
    assert.notEqual(res.status, 200, evil);
    assert.ok(!res.body.includes('http-server"'), evil);
  }
});

test('Host, method, cross-origin and preload checks', async () => {
  const before = await getState();
  assert.equal((await request('GET', '/status', { Host: `evil.example:${port}` })).status, 403);
  assert.equal((await request('GET', '/status', { Host: `localhost:${port}` })).status, 200);
  for (const method of ['POST', 'HEAD']) {
    assert.equal((await request(method, '/done')).status, 405, method);
    assert.equal((await request(method, '/reset')).status, 405, method);
    assert.equal((await request(method, '/ticket')).status, 405, method);
  }
  assert.equal((await request('POST', '/status')).status, 405);
  assert.equal((await request('POST', '/en/')).status, 405);
  for (const headers of [
    { Origin: 'https://evil.example' }, { Origin: 'null' }, { Origin: `http://127.0.0.1:${port + 1}` },
    { 'Sec-Fetch-Site': 'cross-site' }, { 'Sec-Fetch-Site': 'same-site' },
    { 'Sec-Fetch-Site': 'none', 'Sec-Purpose': 'prefetch;prerender' },
  ]) {
    assert.equal((await request('GET', '/done', headers)).status, 403, JSON.stringify(headers));
    assert.equal((await request('GET', '/reset', headers)).status, 403, JSON.stringify(headers));
    assert.equal((await request('GET', '/ticket', headers)).status, 403, JSON.stringify(headers));
  }
  assert.deepEqual(await getState(), before);
  assert.equal((await request('GET', '/reset', { Origin: `http://127.0.0.1:${port}` })).status, 204);
  for (const site of ['same-origin', 'none']) {
    assert.equal((await request('GET', '/reset', { 'Sec-Fetch-Site': site })).status, 204, site);
  }
});

test('/ticket/<id> tells whether a ticket is still out, without changing state', async () => {
  const check = async (id, status, text) => {
    const before = await getState();
    const res = await request('GET', `/ticket/${id}`);
    assert.equal(res.status, status, id);
    assert.match(res.body, text);
    assert.equal((await request('HEAD', `/ticket/${id}`)).status, status, id);
    assert.deepEqual(await getState(), before);
  };
  const { body: returned } = await request('GET', '/ticket');
  const { body: cleared } = await request('GET', '/ticket');
  await check(returned, 200, /not returned yet/);
  await request('GET', `/done?ticket=${returned}`);
  await check(returned, 404, /already returned or cleared/);
  await check(cleared, 200, /not returned yet/);
  await request('GET', '/reset');
  await check(cleared, 404, /already returned or cleared/);
  await check('nope', 404, /^Unknown ticket/);
  await check('', 400, /^Empty ticket/);
  assert.equal((await request('POST', `/ticket/${returned}`)).status, 405);
});

test('CLI takes and returns tickets, and prints why a return is refused', async () => {
  const p = String(port);
  const taken = await runBin('ticket', '--port', p);
  assert.equal(taken.code, 0);
  const ticket = taken.out.trim();
  assert.match(ticket, UUID);
  for (const [args, message] of [[[], /^error: Ticket required/], [[''], /^error: Ticket required/], [['a&b'], /^error: Unknown ticket/]]) {
    const res = await runBin('done', ...args, '--port', p);
    assert.equal(res.code, 1);
    assert.match(res.err, message);
  }
  assert.equal((await runBin('done', ticket, '--port', p)).code, 0);
  assert.equal(JSON.parse(await signal('status', port)).done, true);
  const again = await runBin('done', ticket, '--port', p);
  assert.equal(again.code, 0);
  assert.match(again.out, /already returned/);

  await signal('ticket', port);
  assert.equal((await runBin('reset', '--port', p)).code, 0);
  const status = await runBin('status', '--port', p);
  assert.equal(JSON.parse(status.out).done, true);
});

test('starting again while running only opens the page', async () => {
  const urls = [];
  const second = await start(port, { open: (url) => urls.push(url) });
  assert.deepEqual(urls, [server.url]);
  await second.close();
  assert.equal((await request('GET', '/status')).status, 200, 'the running server is not affected');
});

test('CLI failures exit 1 with one readable line', async () => {
  const other = http.createServer((req, res) => res.end('{}'));
  await new Promise((resolve) => other.listen(0, '127.0.0.1', resolve));
  const inUse = await runBin('--port', String(other.address().port));
  other.close();
  assert.equal(inUse.code, 1);
  assert.match(inUse.err, /already in use/);
  const offline = await runBin('done', '--port', '1');
  assert.equal(offline.code, 1);
  assert.match(offline.err, /^error: cannot reach/);
  for (const args of [['bogus'], ['--static', 'x'], ['--port'], ['--port', '70000'], ['start', 'x'], ['reset', 'x'], ['done', 'a', 'b']]) {
    const res = await runBin(...args);
    assert.equal(res.code, 1, args.join(' '));
    assert.match(res.err, /^error: /);
  }
  assert.match((await runBin('--help')).out, /usage:/);
});

test('parseArgs defaults', () => {
  assert.deepEqual(parseArgs([]), { command: 'start', port: 8787 });
  assert.deepEqual(parseArgs(['done', '-p', '9000']), { command: 'done', port: 9000 });
  assert.deepEqual(parseArgs(['done', 'x']), { command: 'done', port: 8787, ticket: 'x' });
});

test('missing http-server is installed once, and a failed install explains what to run', () => {
  let installed = false;
  let runs = 0;
  ensureDependencies({ has: () => installed, install: () => ((runs += 1), (installed = true)) });
  ensureDependencies({ has: () => installed, install: () => ((runs += 1), true) });
  assert.equal(runs, 1);
  assert.throws(() => ensureDependencies({ has: () => false, install: () => false }), /npm ci --omit=dev/);
});
