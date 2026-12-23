// Local HTTP server: done-signal API (JSON + SSE) plus the static pages in public/.
//
//   GET /events   SSE: current state on connect, then changes; ": ping" heartbeat
//   GET /status   {"done": false, "tickets": [{"id", "at"}]} or {"done": true, "at": <ms>, "tickets": []},
//                 plus "listeners": open /events streams (0: no page is open, so nothing holds a wake lock)
//   GET /ticket   issue a ticket, done=false, broadcast, 200 with the id as text
//   GET /ticket/<id>   200 while the ticket is not returned yet, otherwise 404; changes nothing
//   GET /done?ticket=<id>   return a ticket, broadcast, 204; the last one sets done=true with a new `at`
//   GET /reset    clear all tickets, done=true with a new `at`, broadcast, 204
//   GET /_test    SSE test page (no wake lock)
//   GET /...      public/, served by http-server

import { randomUUID } from 'node:crypto';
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
 * Whether /ticket, /done or /reset may act on this request. They are plain GETs, so any web page could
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
  /** @type {number | null} When the latest done signal happened (ms epoch); null while not done. */
  let doneAt = null;
  /** @type {Map<string, number>} Tickets not returned yet, with their issue time. */
  const tickets = new Map();
  /** @type {Set<string>} Tickets returned or cleared, so that a retry is not reported as unknown. */
  const settled = new Set();
  let port = 0;

  // http-server compares showDir with the string 'false'. Its own listener is never opened:
  // requests are handed to it below, so SSE never passes through its middleware.
  const files = httpServer.createServer({
    root: PUBLIC_DIR,
    cache: -1,
    showDir: 'false',
    showDotfiles: false,
  }).server;

  function getState() {
    const list = [...tickets].map(([id, at]) => ({ id, at }));
    return doneAt === null ? { done: false, tickets: list } : { done: true, at: doneAt, tickets: list };
  }

  function setDone(done) {
    doneAt = done ? Date.now() : null;
    const state = getState();
    for (const res of clients) sseSend(res, state);
  }

  function handleTicket(res) {
    const id = randomUUID();
    tickets.set(id, Date.now());
    setDone(false);
    res.setHeader('Cache-Control', 'no-store');
    sendText(res, 200, id);
  }

  function handleTicketCheck(res, ticket) {
    res.setHeader('Cache-Control', 'no-store');
    if (ticket === '') return sendText(res, 400, 'Empty ticket: use /ticket/<id> with the id from /ticket.');
    if (tickets.has(ticket)) return sendText(res, 200, 'Ticket not returned yet.');
    return sendText(res, 404, settled.has(ticket)
      ? 'Ticket already returned or cleared.'
      : 'Unknown ticket: this server did not issue it, or it restarted since.');
  }

  /**
   * A ticket is always required. Otherwise a job that never took one would work fine alone, but
   * silently lose the wake lock whenever another job returns the last ticket.
   * @param {string | null} ticket Ticket to return; null when the request has none.
   */
  function handleDone(res, ticket) {
    res.setHeader('Cache-Control', 'no-store');
    if (!ticket) {
      return sendText(res, 400, 'Ticket required: get one from /ticket when a job starts, and return it with '
        + '/done?ticket=<id> when the job ends. If you never took one, there is nothing to return.');
    }
    if (settled.has(ticket)) {
      return sendText(res, 200, 'Ticket already returned or cleared; nothing to do.');
    }
    if (!tickets.delete(ticket)) {
      return sendText(res, 404, 'Unknown ticket: this server did not issue it. Check the ticket for typos. '
        + 'If the server restarted, old tickets are gone and there is nothing to return.');
    }
    settled.add(ticket);
    setDone(tickets.size === 0);
    res.writeHead(204);
    res.end();
  }

  function handleReset(res) {
    for (const id of tickets.keys()) settled.add(id);
    tickets.clear();
    setDone(true);
    res.writeHead(204, { 'Cache-Control': 'no-store' });
    res.end();
  }

  function handleEvents(req, res) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write(`retry: ${RETRY_MS}\n\n`);
    sseSend(res, getState());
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
      const body = JSON.stringify({ ...getState(), listeners: clients.size });
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'Content-Length': Buffer.byteLength(body),
      });
      return res.end(body);
    }
    if (pathname.startsWith('/ticket/')) {
      if (!read) return methodNotAllowed(res, 'GET, HEAD');
      return handleTicketCheck(res, pathname.slice('/ticket/'.length));
    }
    if (pathname === '/ticket' || pathname === '/done' || pathname === '/reset') {
      if (req.method !== 'GET') return methodNotAllowed(res, 'GET');
      if (!maySignal(req, host)) return sendText(res, 403, 'Forbidden: cross-origin or preload request');
      if (pathname === '/ticket') return handleTicket(res);
      if (pathname === '/done') return handleDone(res, url.searchParams.get('ticket'));
      return handleReset(res);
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
