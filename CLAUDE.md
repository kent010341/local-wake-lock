# local-wake-lock

One local server that serves a screen wake lock page and a "job done" signal API. Merged from two earlier projects (a static wake lock page and an SSE done-signal server); it does not depend on them.

## Principles

- The user's intended action on the page is **doing nothing**. Keep the UI minimal and use plain technical terms: no themes, puns or decoration.
- The page is plain HTML / JS / CSS: no build step, no framework. The only runtime dependency is `http-server` (exact version).
- States and errors stay visible as text; respect `prefers-reduced-motion`.
- Endpoints are fixed and same-origin. Do not add path, CORS or signal on/off settings; `--port` is the only option.

## Commands

- `npm start` / `node bin/local-wake-lock [--port N]` - start; always opens the default browser.
- `npm test` - unit, server and CLI tests (Node test runner, no browser).
- `npm run test:e2e` - Playwright with real Chromium (`npx playwright install chromium` once).

## Structure

- `bin/local-wake-lock` - extensionless Node entry (POSIX, Git Bash, npm link). CommonJS, because `package.json` must not set `"type": "module"` (older Node could not even print the version error). `bin/local-wake-lock.cmd` calls it for cmd / PowerShell and double-click; it pauses only when a start without arguments fails, so agents never hang on it. It looks for Node itself when PATH lacks it: Explorer may pass `%NVM_SYMLINK%` unexpanded, so test it by opening it with `explorer.exe`, not from a terminal.
- `lib/cli.mjs` - arguments, Node version check, dependency check and one-time `npm ci --omit=dev`, browser opening, `ticket|done|reset|status` client. Static imports must be Node built-ins only.
- `lib/server.mjs` - `createServer()`: Host and cross-site checks, API, SSE; everything else is handed to http-server's request listener. SSE must not go through http-server's middleware.
- `lib/take-ticket.mjs` - `takeTicket()` for the skill: starts the server in the background or opens the page when needed. Node built-ins only.
- `skills/wake-lock-ticket/` - Claude Code skill, linked (not copied) into the personal skills directory. `scripts/ticket.mjs take|return` is a thin entry.
- `lib/test-page.html` - page served at `/_test`.
- `public/` - everything the browser may fetch.
  - `index.html`, `mini.html` - redirect to `./<locale>/`, keeping query and hash.
  - `en/`, `zh/` - locale copies of the full page and the mini page (280x240). Same structure and ids (tested).
  - `script.js`, `styles.css` (full page), `mini.js`, `mini.css` (mini page) - shared by both locales.
  - `lib/` (import map alias `@wake-lock/`): `wake-controller.js` (per-document lock, 1s retry, deadline), `session.js` (settings shared across windows), `status-view.js` (icon and status text), `window-navigation.js` (pop-up, Picture-in-Picture, return link), `done-signal.js` (`/events` listener), `i18n.js`.
  - `assets/icons/` - Lucide SVGs with their license text.
- `tests/behavior.test.mjs` - browser modules in mocked `vm` contexts; a module loaded there cannot import other modules. `tests/server.test.mjs` - server and CLI. `tests/take-ticket.test.mjs` - the skill's script. `e2e/app.spec.mjs` - one server per test.

## Endpoints

`GET /events`, `GET /status`, `GET /ticket`, `GET /ticket/<id>`, `GET /done?ticket=<id>`, `GET /reset`, `GET /_test`. There is one done state, because the machine has one screen to keep awake; a ticket id is the only parameter. Tickets let several agents share it: done is set when the last one is returned.

- Tickets never expire; a person returns a lost one, or uses `/reset`, which clears all tickets and sets done.
- `/ticket/<id>` only checks: 200 while not returned, else 404. The id is in the path so that a forgotten parameter cannot issue a new ticket.
- `/done` always needs a ticket (400 without one or with an empty one, such as an unset shell variable). Do not bring back a ticketless done: it works for a job running alone, then silently loses the wake lock when another job returns the last ticket. A returned or cleared ticket is 200 (safe to retry), a never-issued one 404 (a typo must not look like success, or the real ticket keeps the screen awake). Error texts must not suggest `/reset`, or an agent may drop the tickets of others.

`/ticket`, `/done` and `/reset` are GET so they are easy to call and to put in a prompt; cross-site and preload requests are rejected by `Origin`, `Sec-Fetch-Site` and `Sec-Purpose`.

## Behavior notes

- Each visible document holds its own lock; hidden documents lose it. A fully covered window counts as hidden.
- Session: `?session=<uuid>` in the URL; settings (absolute `deadline`, `duration`, `done`, `resumedAt`) in localStorage plus BroadcastChannel. `127.0.0.1` and `localhost`, and each port, are separate origins with separate storage.
- Mini windows: at most one per full page. The new kind opens first, then the other closes, so a blocked pop-up never costs the current window. PiP needs a click, a secure context and a top-level page; any failure falls back to the pop-up. The PiP window is an iframe of `mini.html?...&pip` and closes with the full page; the pop-up outlives it.
- Pop-up position: `left=0,top=99999` relies on the browser clamping it to the bottom left. Do not compute screen positions.
- `?popup` opens the pop-up on load, never PiP (no user gesture).
- Done signal: a signal counts only if its `at` >= max(document start, session `resumedAt`), so an old done state does not stop a fresh page. Resuming, cancelling or applying a timer sets `done: false, resumedAt: now`. `done` wins over an expired timer. The mini page listens too.
- Pages keep listening while done. A `status` with tickets resumes a done session but must not touch `resumedAt`: the ticket may already be returned, and that done signal would be ignored as too old. The timer is kept.
- The browser reconnects `/events` after network errors; a stream it closes for good is replaced after 5s. A lost server never affects the wake lock.
- `crypto.randomUUID` needs a secure context, so `session.js` falls back to `crypto.getRandomValues`. Tickets come from Node and need no fallback.

## Skill notes

- The user is usually away for a long time, so a message alone does not help: a server that is not running is started, not just reported. `/ticket` is tried first; only `ECONNREFUSED` starts one.
- A ticket without an open page keeps nothing awake, and a background server easily outlives its page. `/status` has `listeners` so that `takeTicket()` can open one. It is not in SSE events, which only carry state.
- Node resolves the script's real path, so relative imports reach this project through the link without `PATH`. A copied skill or a plugin cache would lose that.
- The skill uses its script, not `curl`: in Windows PowerShell 5.1 `curl` is an alias of `Invoke-WebRequest`.
- `SKILL.md` must keep saying what returning a ticket means (the computer may sleep), or agents return it after a single step. Keep all rules in that file: it is loaded in full when the skill is called, other files are not.
- `allowed-tools` only lasts for the turn that calls the skill, so a later return would wait at a permission prompt with nobody there. The hook in `SKILL.md` approves it, so users need no settings. It is inline and runs `node` with `args`: `${CLAUDE_SKILL_DIR}` is not expanded in hooks, and a failing hook can block every shell command of the session.
- `SKILL.md` explains that a browser page must stay open, or agents that free resources (load tests) ask the user to close every browser. They should know it, not talk about it.
- Waiting for the user: return the ticket by default, keep it with `--remote`. Stacked skills all receive the same arguments.

## i18n

Locales: `en`, `zh` (zh-TW, used for every `zh-*`). Static text: edit both `public/en/` and `public/zh/`. Script-rendered text: add the key to both dictionaries in `public/lib/i18n.js` with the same placeholders (tested).

## Git workflow

- Remote: `git@github.com:kent010341/local-wake-lock.git`. Commit directly to `master`; no branches or pull requests needed.
- When a single task is complete and `npm test` and `npm run test:e2e` pass, push right away without asking.
- On Windows, push from PowerShell, not Git Bash: the SSH key is in the Windows ssh-agent.
- `bin/local-wake-lock` must stay LF and executable in git (`git update-index --chmod=+x`); `*.cmd` is CRLF.
