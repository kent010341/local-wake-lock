// Take a ticket for an agent whose user is probably away: start the server or open the page if needed.
// Used by skills/wake-lock-ticket. Only Node built-ins may be imported, as in cli.mjs.

import { spawn } from 'node:child_process';
import { closeSync, mkdtempSync, openSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_PORT, signal } from './cli.mjs';

const BIN = fileURLToPath(new URL('../bin/local-wake-lock', import.meta.url));
const POLL_MS = 250;
// The first start may have to install http-server. Agents usually stop a command after 120s.
const START_TIMEOUT_MS = 90_000;

/**
 * Run `local-wake-lock` in the background, so that it outlives the agent. It starts the server and
 * opens the page, or only opens the page if the server is already running.
 * @param {number} port Port to use.
 * @returns {{failure: () => string | null, log: string}} `failure` is null until the process fails.
 */
function launchInBackground(port) {
  const log = path.join(mkdtempSync(path.join(tmpdir(), 'local-wake-lock-')), 'server.log');
  const fd = openSync(log, 'a');
  let failure = null;
  const child = spawn(process.execPath, [BIN, '--port', String(port)], {
    detached: true,
    stdio: ['ignore', fd, fd],
    windowsHide: true,
  });
  closeSync(fd);
  child.on('error', (error) => (failure = error.message));
  // Code 0 is not a failure: another agent started the server first.
  child.on('exit', (code) => {
    if (code !== 0) failure = readFileSync(log, 'utf8').trim() || `exit code ${code}`;
  });
  child.unref();
  return { failure: () => failure, log };
}

/**
 * Take a ticket. A refused connection starts the server; a server without any open page gets one,
 * because a ticket alone keeps nothing awake.
 * @param {{port?: number, launch?: typeof launchInBackground, timeout?: number}} [options]
 *   `launch` and `timeout` are replaceable for tests.
 * @returns {Promise<string>} The ticket.
 */
export async function takeTicket({ port = DEFAULT_PORT, launch = launchInBackground, timeout = START_TIMEOUT_MS } = {}) {
  try {
    const ticket = await signal('ticket', port);
    if (JSON.parse(await signal('status', port)).listeners === 0) launch(port);
    return ticket;
  } catch (error) {
    if (error.code !== 'ECONNREFUSED') throw error;
  }

  const started = launch(port);
  const deadline = Date.now() + timeout;
  for (;;) {
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    try {
      return await signal('ticket', port);
    } catch (error) {
      if (error.code !== 'ECONNREFUSED') throw error;
    }
    if (started.failure()) throw new Error(`could not start local-wake-lock: ${started.failure()}`);
    if (Date.now() > deadline) throw new Error(`local-wake-lock did not start in time; see ${started.log}`);
  }
}
