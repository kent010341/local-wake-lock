// Local HTTP server: done-signal API (JSON + SSE) plus the static pages in public/.
//
//   GET /events   SSE: current state on connect, then changes; ": ping" heartbeat
//   GET /status   {"done": false} or {"done": true, "at": <ms of latest /done>}
//   GET /done     done=true with a new `at`, broadcast, 204
//   GET /reset    done=false, broadcast, 204
//   GET /_test    SSE test page (no wake lock)
//   GET /...      public/, served by http-server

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

function sseSend(res, state) {
  res.write(`event: ${state.done ? 'done' : 'status'}\ndata: ${JSON.stringify(state)}\n\n`);
}

/**
 * Whether /done or /reset may act on this request. They are plain GETs, so any web page could
 * trigger them with an <img>, and browsers send no Origin on that. Sec-Fetch-Site covers it:
 * "none" is the address bar, and curl and the CLI send neither header. Browsers may also preload
 * an address while it is being typed (Sec-Purpose); that is not a visit yet.
 */
function maySignal({ headers }, host) {
  const { origin, 'sec-fetch-site': site, 'sec-purpose': purpose } = headers;
  return (origin === undefined || origin === `http://${host}`)
    && (site === undefined || site === 'same-origin' || site === 'none')
    && !purpose?.includes('prefetch');
}

/**
 * Create the server without listening.
 * @returns {{listen: (port: number) => Promise<number>, close: () => Promise<void>}}
 *   `listen` resolves with the actual port and rejects on errors such as EADDRINUSE.
 */
export function createServer() {
  /** @type {Set<http.ServerResponse>} Open SSE streams. */
  const clients = new Set();
  /** @type {{done: false} | {done: true, at: number}} `at` (ms epoch) identifies each done signal. */
  let state = { done: false };
  let port = 0;

  // http-server compares showDir with the string 'false'. Its own listener is never opened:
  // requests are handed to it below, so SSE never passes through its middleware.
  const files = httpServer.createServer({
    root: PUBLIC_DIR,
    cache: -1,
    showDir: 'false',
    showDotfiles: false,
  }).server;

  function setDone(done) {
    state = done ? { done, at: Date.now() } : { done };
    for (const res of clients) sseSend(res, state);
  }

  function handleEvents(req, res) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write(`retry: ${RETRY_MS}\n\n`);
    sseSend(res, state);
    clients.add(res);
    req.socket.setKeepAlive(true);
    res.on('close', () => clients.delete(res));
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
      return handleEvents(req, res);
    }
    if (pathname === '/status') {
      if (!read) return methodNotAllowed(res, 'GET, HEAD');
      const body = JSON.stringify(state);
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'Content-Length': Buffer.byteLength(body),
      });
      return res.end(body);
    }
    if (pathname === '/done' || pathname === '/reset') {
      if (req.method !== 'GET') return methodNotAllowed(res, 'GET');
      if (!maySignal(req, host)) return sendText(res, 403, 'Forbidden: cross-origin or preload request');
      setDone(pathname === '/done');
      res.writeHead(204, { 'Cache-Control': 'no-store' });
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
    for (const res of clients) res.write(': ping\n\n');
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
