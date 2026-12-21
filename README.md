# local-wake-lock

Keeps your screen awake from a page on your own machine, and lets the screen sleep again when a local job is done. One command starts a server on `127.0.0.1` and opens the page; the page takes a [screen wake lock](https://developer.mozilla.org/en-US/docs/Web/API/Screen_Wake_Lock_API) with no further action.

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
npm run build; local-wake-lock done  # let the screen sleep when the job ends
local-wake-lock status               # {"done":false} or {"done":true,"at":<ms>}
local-wake-lock reset
```

`done`, `reset` and `status` also take `--port`. Without the CLI, or in a prompt for an AI agent: `curl http://127.0.0.1:8787/done`. Opening that address in a browser works too (the browser stays on its current page).

### The page

- Keep the page visible; hidden or minimized pages lose the lock, and it is taken again when they return. A window completely covered by others may count as hidden.
- **Pop-up window**: a small window that keeps its own lock, so the full page can be closed.
- **Always-on-top window**: the same view in Document Picture-in-Picture, which nothing can cover. Keep the full page open (minimized is fine). The button is disabled in browsers without support; if opening fails, the pop-up opens instead.
- **Timer**: 1 minute to 168 hours 59 minutes, shared by the full page and its mini window.
- **Done signal**: only a job that finishes while the page is keeping the screen awake counts. *Keep awake* resumes.
- `?popup` in the URL opens the pop-up on load, if the browser allows it.
- English and Traditional Chinese: picked from the browser language, switchable at the bottom of the page.

## HTTP API

| Method | Path | Description |
|---|---|---|
| GET | `/events` | SSE: the current state on connect, then changes; `: ping` every 20 seconds |
| GET | `/status` | `{"done": false}` or `{"done": true, "at": <ms>}` |
| GET | `/done` | Mark done with a new `at` and broadcast; 204 |
| GET | `/reset` | Clear and broadcast; 204 |
| GET | `/_test` | SSE test page without a wake lock |

No endpoint takes parameters; there is one shared done state. SSE events are `status` (`{"done":false}`) and `done` (`{"done":true,"at":<ms>}`). A new connection first gets the current state, so compare `at` with when you started waiting. State lives in memory only.

The server binds `127.0.0.1` only, rejects unknown `Host` headers (DNS rebinding), and rejects `/done` and `/reset` requests that come from other sites (`Origin`, `Sec-Fetch-Site`) or from browser preloading (`Sec-Purpose`).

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
