# local-wake-lock

Keeps your screen awake from a page on your own machine, and lets the screen sleep again when your local jobs are done. One command starts a server on `127.0.0.1` and opens the page; the page takes a [screen wake lock](https://developer.mozilla.org/en-US/docs/Web/API/Screen_Wake_Lock_API) with no further action.

## Install

Needs Node 22 or later (with npm).

```sh
git clone https://github.com/kent010341/local-wake-lock.git
```

Then add the `bin` directory to your `PATH`:

- **Windows** (PowerShell, current user; open a new terminal afterwards):
  ```powershell
  [Environment]::SetEnvironmentVariable('Path', [Environment]::GetEnvironmentVariable('Path', 'User') + ';C:\path\to\local-wake-lock\bin', 'User')
  ```
- **macOS / Linux** (in `~/.zshrc` or `~/.bashrc`):
  ```sh
  export PATH="/path/to/local-wake-lock/bin:${PATH}"
  ```

Or run `npm link` in the project directory instead.

The only runtime dependency is [http-server](https://github.com/http-party/http-server). If it is missing, the first start runs `npm ci --omit=dev` in the project directory; if that fails, it prints the command to run yourself.

## Use

```sh
local-wake-lock                      # start on port 8787 and open the page
local-wake-lock --port 9000
local-wake-lock ticket               # take a ticket when a job starts
local-wake-lock done <ticket>        # return it when the job ends
local-wake-lock status               # current state as JSON
local-wake-lock reset                # clear all tickets and let the screen sleep now
```

`ticket`, `done`, `reset` and `status` also take `--port`. On Windows you can also double-click `bin\local-wake-lock.cmd`; closing its window stops the server. Starting it again while it is running only opens the page.

### Tickets

Each job or agent takes a ticket when it starts and returns it when it ends, also when it is the only one: a job without a ticket is not waited for. The screen can sleep after the last ticket is returned. A page that is still open takes the wake lock again when a new ticket is issued.

```sh
ticket="$(local-wake-lock ticket)"
npm run build; local-wake-lock done "${ticket}"
```

In Claude Code, use the [skill](#claude-code-skill). In a prompt for another AI agent:

```text
Before you start, run `curl -sS http://127.0.0.1:8787/ticket` and remember the ticket it prints.
When all work is finished, run `curl -sS "http://127.0.0.1:8787/done?ticket=<ticket>"`.
```

Do not add `-f` to `curl`: it hides the text that explains an error.

Tickets do not expire. If an agent stops without returning its ticket, find it with `local-wake-lock status` (`at` is when it was issued) and return it with `local-wake-lock done <ticket>`. To drop all tickets and let the screen sleep, run `local-wake-lock reset`; do not put that in an agent's prompt, because it also drops the tickets of others. The timer on the page still applies as an upper limit.

### Claude Code skill

`/wake-lock-ticket` tells Claude to take a ticket now and return it when all work is finished. It works in every project once `skills/wake-lock-ticket` is linked into your personal skills directory, and does not need `local-wake-lock` in `PATH`. That directory is `~/.claude/skills`, or `skills` inside `CLAUDE_CONFIG_DIR` if you set it. Run this in the project directory, then start a new Claude Code session:

- **Windows** (PowerShell):
  ```powershell
  $skills = "$HOME\.claude\skills"
  New-Item -ItemType Directory -Force $skills
  New-Item -ItemType Junction -Path "$skills\wake-lock-ticket" -Target "$PWD\skills\wake-lock-ticket"
  ```
- **macOS / Linux**:
  ```sh
  mkdir -p ~/.claude/skills
  ln -s "${PWD}/skills/wake-lock-ticket" ~/.claude/skills/wake-lock-ticket
  ```

Link it, do not copy it: the skill finds the server through the link.

```text
/wake-lock-ticket                               in the middle of a task
/other-skill /wake-lock-ticket ABC-123          together with another skill
/other-skill /wake-lock-ticket ABC-123 --remote
```

- When Claude cannot continue without your answer, it returns the ticket before asking and takes a new one afterwards. With `--remote` it keeps the ticket, so that you can answer from another device. Skills used together get the same arguments, so put `--remote` last.
- If the server is not running, it is started in the background on port 8787 and the page opens. The page also opens if the server runs without one. The skill cannot tell whether an open page is hidden.
- A server started this way has no window. To stop it:
  - Windows (PowerShell): `Stop-Process -Id (Get-NetTCPConnection -LocalPort 8787 -State Listen).OwningProcess`
  - macOS / Linux: `kill "$(lsof -t -i tcp:8787 -s tcp:LISTEN)"`
- While Claude waits for a permission prompt it cannot return its ticket. The skill allows its own commands only for the turn in which you call it. To allow them always, add this to `permissions.allow` in your Claude Code settings, with the path that Claude shows when it runs the command (and the same with `PowerShell(...)` if it uses that tool):
  ```json
  "Bash(node \"/home/you/.claude/skills/wake-lock-ticket/scripts/ticket.mjs\" *)"
  ```

### The page

- Keep the page visible; hidden or minimized pages lose the lock, and it is taken again when they return. A window completely covered by others may count as hidden.
- **Pop-up window**: a small window that keeps its own lock, so the full page can be closed.
- **Always-on-top window**: the same view in Document Picture-in-Picture, which nothing can cover. Keep the full page open (minimized is fine). The button is disabled in browsers without support; if opening fails, the pop-up opens instead.
- **Timer**: 1 minute to 168 hours 59 minutes, shared by the full page and its mini window.
- **Done signal**: only a signal that arrives while the page is keeping the screen awake counts. *Keep awake* or a new ticket resumes. The bottom of the page shows how many tickets are not returned yet.
- `?popup` in the URL opens the pop-up on load, if the browser allows it.
- English and Traditional Chinese: picked from the browser language, switchable at the bottom of the page.

## HTTP API

| Method | Path | Description |
|---|---|---|
| GET | `/events` | SSE: the current state on connect, then changes; `: ping` every 20 seconds |
| GET | `/status` | `{"done": false, "tickets": [{"id": "<uuid>", "at": <ms>}]}` or `{"done": true, "at": <ms>, "tickets": []}`, plus `"listeners"`: the number of open `/events` streams |
| GET | `/ticket` | Issue a ticket, clear done and broadcast; 200 with the ticket as plain text |
| GET | `/ticket/<id>` | Check a ticket without changing anything: 200 if it is not returned yet; 404 if it is returned, cleared or unknown (the text says which) |
| GET | `/done?ticket=<id>` | Return a ticket and broadcast; 204. The last one marks done with a new `at` |
| GET | `/reset` | Clear all tickets, mark done with a new `at` and broadcast; 204 |
| GET | `/_test` | SSE test page without a wake lock |

Returning a ticket again, or after a reset, answers 200 and changes nothing. A ticket this server did not issue gets 404, and a missing or empty one 400. All errors explain themselves in plain text.

SSE events are `status` (not done) and `done`, with the same JSON as `/status` but without `listeners`. A new connection first gets the current state, so compare `at` with when you started waiting. State lives in memory only, so a restart drops all tickets.

The server binds `127.0.0.1` only, rejects unknown `Host` headers (DNS rebinding), and rejects `/ticket`, `/done` and `/reset` requests that come from other sites (`Origin`, `Sec-Fetch-Site`) or from browser preloading (`Sec-Purpose`).

## Known limits

- Browsers allow about 6 HTTP/1.1 connections per origin, and every open page or mini window holds one for `/events`. With more than about five open, further pages may not load until one is closed.
- The OS or browser can refuse or release a wake lock (for example in battery saver); the page shows it and keeps retrying.

## Development

```sh
npm install
npm test                          # unit, server and CLI tests
npx playwright install chromium   # once
npm run test:e2e                  # browser tests
```

## Licenses

MIT. Icons in `public/assets/icons/` and `public/favicon.svg` come from [Lucide](https://github.com/lucide-icons/lucide) (ISC, some derived from Feather under MIT), except `mini-window.svg`; each Lucide file contains the full license text.
