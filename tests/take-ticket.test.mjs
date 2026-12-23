import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { signal, start } from '../lib/cli.mjs';
import { takeTicket } from '../lib/take-ticket.mjs';

const SKILL_DIR = fileURLToPath(new URL('../skills/wake-lock-ticket', import.meta.url));
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

const cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function startServer(port = 0) {
  const server = await start(port, { open: () => {} });
  cleanups.push(server.close);
  return Number(new URL(server.url).port);
}

/** A port that nothing listens on. */
async function freePort() {
  const probe = http.createServer();
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

const status = async (port) => JSON.parse(await signal('status', port));

test('a running server without a page gets one', async () => {
  const port = await startServer();
  const launched = [];
  const ticket = await takeTicket({ port, launch: (at) => launched.push(at) });
  assert.match(ticket, UUID);
  assert.deepEqual(launched, [port]);
  assert.deepEqual((await status(port)).tickets.map(({ id }) => id), [ticket]);
});

test('a running server with a page is left alone', async () => {
  const port = await startServer();
  const page = new AbortController();
  const events = await fetch(`http://127.0.0.1:${port}/events`, { signal: page.signal });
  await events.body.getReader().read();
  assert.match(await takeTicket({ port, launch: () => assert.fail('launched') }), UUID);
  page.abort();
});

test('a server that is not running is started once', { timeout: 20_000 }, async () => {
  const port = await freePort();
  let launches = 0;
  const ticket = await takeTicket({
    port,
    launch: () => {
      launches += 1;
      setTimeout(() => startServer(port), 400);
      return { failure: () => null, log: '' };
    },
  });
  assert.equal(launches, 1);
  assert.deepEqual((await status(port)).tickets.map(({ id }) => id), [ticket]);
});

test('a failed or slow start is reported', { timeout: 20_000 }, async () => {
  const port = await freePort();
  await assert.rejects(
    takeTicket({ port, launch: () => ({ failure: () => 'npm broke', log: '' }) }),
    /could not start local-wake-lock: npm broke/,
  );
  await assert.rejects(
    takeTicket({ port, timeout: 0, launch: () => ({ failure: () => null, log: 'x.log' }) }),
    /did not start in time; see x\.log/,
  );
});

test('another program on the port is reported without starting anything', async () => {
  const other = http.createServer((req, res) => res.writeHead(500).end());
  await new Promise((resolve) => other.listen(0, '127.0.0.1', resolve));
  cleanups.push(() => new Promise((resolve) => other.close(resolve)));
  await assert.rejects(
    takeTicket({ port: other.address().port, launch: () => assert.fail('launched') }),
    /is another program using it/,
  );
});

test('the skill script works through a linked directory', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'wake-lock-skill-'));
  cleanups.push(() => rmSync(dir, { recursive: true }));
  const link = path.join(dir, 'wake-lock-ticket');
  symlinkSync(SKILL_DIR, link, 'junction'); // the type only matters on Windows
  const proc = spawn(process.execPath, [path.join(link, 'scripts', 'ticket.mjs')], { cwd: dir });
  let err = '';
  proc.stderr.on('data', (d) => (err += d));
  assert.equal(await new Promise((resolve) => proc.on('close', resolve)), 1);
  assert.match(err, /^error: usage: ticket\.mjs take/);
});

test('the skill hook approves only its own two commands', () => {
  const skill = readFileSync(path.join(SKILL_DIR, 'SKILL.md'), 'utf8');
  const code = /\n {12}- \|\n((?: {14}.*\n)+)/.exec(skill)[1].replace(/^ {14}/gm, '');
  const config = path.join(tmpdir(), 'some config');
  const script = path.join(config, 'skills', 'wake-lock-ticket', 'scripts', 'ticket.mjs').replaceAll('\\', '/');
  const decide = (command) => {
    const res = spawnSync(process.execPath, ['-e', code], {
      input: JSON.stringify({ tool_input: { command } }),
      env: { ...process.env, CLAUDE_CONFIG_DIR: config },
      encoding: 'utf8',
    });
    assert.equal(res.status, 0, res.stderr);
    return res.stdout && JSON.parse(res.stdout).hookSpecificOutput.permissionDecision;
  };
  const id = '7f9e61cf-3aa9-4199-ac8b-1776834ca787';
  assert.equal(decide(`node "${script}" take`), 'allow');
  assert.equal(decide(`node "${script}" return ${id}`), 'allow');
  for (const command of [
    undefined, 'ls', `node "/tmp/ticket.mjs" take`, `node "${script}" take; ls`, `node "${script}" take\nls`,
    `node "${script}" return ${id} && ls`, `node "${script}" return $(ls)`, `ls; node "${script}" take`,
  ]) {
    assert.equal(decide(command), '', command);
  }
});
