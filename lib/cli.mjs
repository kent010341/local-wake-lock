// Command line entry shared by bin/local-wake-lock and bin/local-wake-lock.cmd.
// Only Node built-ins may be imported statically: http-server might not be installed yet.

import { spawn, spawnSync } from 'node:child_process';
import http from 'node:http';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const MIN_NODE = 22;
export const DEFAULT_PORT = 8787;
const HOST = '127.0.0.1';
const PROJECT_DIR = fileURLToPath(new URL('..', import.meta.url));
const INSTALL_COMMAND = 'npm ci --omit=dev';
const SIGNAL_COMMANDS = ['ticket', 'done', 'reset', 'status'];

const USAGE = `usage:
  local-wake-lock [--port ${DEFAULT_PORT}]            start the server and open the page
  local-wake-lock ticket [--port ${DEFAULT_PORT}]     take a ticket and print it; the screen stays awake until it is returned
  local-wake-lock done <ticket> [--port ${DEFAULT_PORT}]  return a ticket (screen can sleep after the last one)
  local-wake-lock reset [--port ${DEFAULT_PORT}]      clear all tickets (screen can sleep now)
  local-wake-lock status [--port ${DEFAULT_PORT}]     print the current state as JSON`;

/** An expected failure: printed as one line, without a stack trace. */
class CliError extends Error {}

/**
 * @param {string[]} argv Arguments after the script name.
 * @returns {{help?: boolean, command: string, port: number, ticket?: string}} Parsed command.
 */
export function parseArgs(argv) {
  const words = [];
  let port = DEFAULT_PORT;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') return { help: true, command: 'start', port };
    if (arg === '--port' || arg === '-p') {
      const value = argv[++i];
      port = Number(value);
      if (!/^\d+$/.test(value ?? '') || port > 65535) throw new CliError(`invalid port: ${value ?? '(missing)'}`);
    } else if (arg.startsWith('-')) {
      throw new CliError(`unknown option: ${arg}`);
    } else {
      words.push(arg);
    }
  }
  const [command = 'start', ...rest] = words;
  if (command !== 'start' && !SIGNAL_COMMANDS.includes(command)) throw new CliError(`unknown command: ${command}`);
  if (rest.length > (command === 'done' ? 1 : 0)) throw new CliError('too many arguments');
  // The server refuses a missing or empty ticket (an unset shell variable) and says why.
  return rest.length ? { command, port, ticket: rest[0] } : { command, port };
}

/** Whether http-server can be loaded from this project. */
function hasHttpServer() {
  try {
    createRequire(import.meta.url).resolve('http-server');
    return true;
  } catch {
    return false;
  }
}

/** Run npm once in the project directory. A shell is needed because npm is npm.cmd on Windows. */
function runInstall() {
  return spawnSync(INSTALL_COMMAND, { cwd: PROJECT_DIR, shell: true, stdio: 'inherit' }).status === 0;
}

/**
 * Make sure http-server is available, installing dependencies once if it is not.
 * @param {{has?: () => boolean, install?: () => boolean}} [deps] Replaceable for tests.
 */
export function ensureDependencies({ has = hasHttpServer, install = runInstall } = {}) {
  if (has()) return;
  console.log(`http-server is not installed; running "${INSTALL_COMMAND}" in ${PROJECT_DIR}`);
  if (!install() || !has()) {
    throw new CliError(`could not install dependencies. Run this yourself, then try again:\n  cd "${PROJECT_DIR}"\n  ${INSTALL_COMMAND}`);
  }
}

/** Open the default browser; on failure the printed URL is enough. */
function openBrowser(url) {
  const [file, args] = {
    win32: ['rundll32', ['url.dll,FileProtocolHandler', url]],
    darwin: ['open', [url]],
  }[process.platform] ?? ['xdg-open', [url]];
  const failed = () => console.log(`could not open a browser; open ${url} yourself`);
  const child = spawn(file, args, { stdio: 'ignore', detached: true });
  child.on('error', failed);
  child.on('exit', (code) => code && failed());
  child.unref();
}

/** Whether the program using this port is local-wake-lock. */
async function isRunning(port) {
  try {
    return typeof JSON.parse(await signal('status', port)).done === 'boolean';
  } catch {
    return false;
  }
}

/**
 * Start the server and open the page. If it is already running on this port, only open the page.
 * @param {number} port Port to listen on; 0 picks a free one.
 * @param {{open?: (url: string) => void}} [deps] Replaceable for tests.
 * @returns {Promise<{url: string, close: () => Promise<void>}>} Running server.
 */
export async function start(port, { open = openBrowser } = {}) {
  ensureDependencies();
  const { createServer } = await import('./server.mjs');
  const server = createServer();
  const pageUrl = (at) => `http://${HOST}:${at}/`;
  let actual;
  try {
    actual = await server.listen(port);
  } catch (error) {
    if (error.code === 'EADDRINUSE') {
      if (await isRunning(port)) {
        console.log(`already running on ${pageUrl(port)}; opening the page`);
        open(pageUrl(port));
        return { url: pageUrl(port), close: async () => {} };
      }
      throw new CliError(`port ${port} on ${HOST} is already in use by another program (pick another with --port)`);
    }
    throw new CliError(error.message);
  }
  const url = pageUrl(actual);
  console.log(`listening on ${url}  (Ctrl+C to stop)`);
  open(url);
  return { url, close: server.close };
}

/**
 * Send ticket / done / reset / status to a running server.
 * @param {string} command One of SIGNAL_COMMANDS.
 * @param {number} port Port of the running server.
 * @param {string} [ticket] Ticket to return with `done`.
 * @returns {Promise<string>} Response body. Rejects with the network error's `code`, if there was one.
 */
export function signal(command, port, ticket) {
  const query = ticket === undefined ? '' : `?ticket=${encodeURIComponent(ticket)}`;
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: HOST, port, path: `/${command}${query}` },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => (body += chunk));
        res.on('end', () => {
          const explained = [400, 404].includes(res.statusCode)
            && res.headers['content-type']?.startsWith('text/plain');
          if (res.statusCode === 200 || res.statusCode === 204) resolve(body);
          else if (explained) reject(new CliError(body));
          else reject(new CliError(`port ${port} answered ${res.statusCode}; is another program using it?`));
        });
      },
    );
    req.setTimeout(5000, () => req.destroy(new Error('timed out')));
    req.on('error', (error) =>
      reject(Object.assign(
        new CliError(`cannot reach local-wake-lock on ${HOST}:${port} (${error.code ?? error.message})`),
        { code: error.code },
      )));
    req.end();
  });
}

/** Run the command line. Expected failures print one line and set exit code 1. */
export async function main(argv = process.argv.slice(2)) {
  try {
    if (Number(process.versions.node.split('.')[0]) < MIN_NODE) {
      throw new CliError(`Node ${MIN_NODE} or later is required (this is ${process.version})`);
    }
    const { help, command, port, ticket } = parseArgs(argv);
    if (help) {
      console.log(USAGE);
    } else if (command === 'start') {
      process.noDeprecation = true; // http-server's dependencies use an old Node API (DEP0066)
      const { close } = await start(port);
      const stop = () => close().then(() => process.exit(0));
      process.on('SIGINT', stop);
      process.on('SIGTERM', stop);
    } else {
      const body = await signal(command, port, ticket);
      if (body) console.log(body);
    }
  } catch (error) {
    if (!(error instanceof CliError)) throw error;
    console.error(`error: ${error.message}`);
    process.exitCode = 1;
  }
}
