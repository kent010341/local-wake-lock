// Local HTTP server: done-signal API (JSON + SSE) plus the static pages in public/.
//
//   GET  /events[?job=]   SSE: current state on connect, then changes; ": ping" heartbeat
//   GET  /status[?job=]   {"done": false} or {"done": true, "at": <ms of latest POST /done>}
//   POST /done[?id=]      done=true with a new `at`, broadcast, 204
//   POST /reset[?id=]     done=false, broadcast, 204
//   GET  /_test           SSE test page (no wake lock)
//   GET  /...             public/, served by http-server

import http from 'node:http';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import httpServer from 'http-server';

export const HOST = '127.0.0.1';
const HEARTBEAT_MS = 20_000;
const RETRY_MS = 2_000;
const PUBLIC_DIR = fileURLToPath(new URL('../public', import.meta.url));
const TEST_PAGE = readFileSync(new URL('./test-page.html', import.meta.url));

function sendText(res, status, text) {
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': Buffer.byteLength(text),
  });
  res.end(text);
}

function methodNotAllowed(res, allow) {
  res.setHeader('Allow', allow);
  sendText(res, 405, 'Method Not Allowed');
}

function jobIdFrom(url) {
  return url.searchParams.get('job') || url.searchParams.get('id') || 'default';
}

/** Public state: `at` (ms epoch of the latest POST /done) identifies each done signal. */
function stateOf(job) {
  return job.done ? { done: true, at: job.at } : { done: false };
}

function sseSend(res, job) {
  res.write(`event: ${job.done ? 'done' : 'status'}\ndata: ${JSON.stringify(stateOf(job))}\n\n`);
}

/**
 * Create the server without listening.
 * @returns {{listen: (port: number) => Promise<number>, close: () => Promise<void>}}
 *   `listen` resolves with the actual port and rejects on errors such as EADDRINUSE.
 */
export function createServer() {
  /** @type {Map<string, {done: boolean, at: number|null, clients: Set<http.ServerResponse>}>} */
  const jobs = new Map();
  let port = 0;

  // http-server compares showDir with the string 'false'. Its own listener is never opened:
  // requests are handed to it below, so SSE never passes through its middleware.
  const files = httpServer.createServer({
    root: PUBLIC_DIR,
    cache: -1,
    showDir: 'false',
    showDotfiles: false,
  }).server;

  function getJob(id) {
    let job = jobs.get(id);
    if (!job) {
      job = { done: false, at: null, clients: new Set() };
      jobs.set(id, job);
    }
    return job;
  }

  function setDone(id, done) {
    const job = getJob(id);
    job.done = done;
    job.at = done ? Date.now() : null;
    for (const res of job.clients) sseSend(res, job);
  }

  function handleEvents(req, res, id) {
    const job = getJob(id);
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write(`retry: ${RETRY_MS}\n\n`);
    sseSend(res, job);
    job.clients.add(res);
    req.socket.setKeepAlive(true);
    res.on('close', () => job.clients.delete(res));
  }

  function handle(req, res) {
    // DNS rebinding guard
    const host = (req.headers.host || '').toLowerCase();
    if (host !== `${HOST}:${port}` && host !== `localhost:${port}`) {
      return sendText(res, 403, 'Forbidden: bad Host header');
    }

    let url;
    try {
      url = new URL(req.url, `http://${host}`);
    } catch {
      return sendText(res, 400, 'Bad Request');
    }
    const { pathname } = url;
    const read = req.method === 'GET' || req.method === 'HEAD';

    if (pathname === '/events') {
      if (req.method !== 'GET') return methodNotAllowed(res, 'GET');
      return handleEvents(req, res, jobIdFrom(url));
    }
    if (pathname === '/status') {
      if (!read) return methodNotAllowed(res, 'GET, HEAD');
      const body = JSON.stringify(stateOf(getJob(jobIdFrom(url))));
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'Content-Length': Buffer.byteLength(body),
      });
      return res.end(body);
    }
    if (pathname === '/done' || pathname === '/reset') {
      if (req.method !== 'POST') return methodNotAllowed(res, 'POST');
      // Browsers always send Origin on POST; curl and the CLI do not. Other sites must not trigger this.
      const { origin } = req.headers;
      if (origin !== undefined && origin !== `http://${host}`) {
        return sendText(res, 403, 'Forbidden: cross-origin request');
      }
      req.resume(); // discard any body
      setDone(jobIdFrom(url), pathname === '/done');
      res.writeHead(204);
      return res.end();
    }

    if (!read) return methodNotAllowed(res, 'GET, HEAD');
    if (pathname === '/_test') {
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Length': TEST_PAGE.length,
        'Cache-Control': 'no-cache',
      });
      return res.end(TEST_PAGE);
    }
    files.emit('request', req, res);
  }

  const server = http.createServer(handle);

  const heartbeat = setInterval(() => {
    for (const job of jobs.values()) for (const res of job.clients) res.write(': ping\n\n');
  }, HEARTBEAT_MS);
  heartbeat.unref();

  return {
    listen: (wanted) =>
      new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(wanted, HOST, () => {
          server.off('error', reject);
          port = server.address().port;
          resolve(port);
        });
      }),
    close: () =>
      new Promise((resolve) => {
        clearInterval(heartbeat);
        server.close(() => resolve());
        server.closeAllConnections(); // open SSE streams never end by themselves
      }),
  };
}
