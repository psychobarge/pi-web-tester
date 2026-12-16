# pi-web-tester

[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
[![pi extension](https://img.shields.io/badge/pi-extension-8A2BE2)](https://pi.dev)
[![node](https://img.shields.io/badge/node-%3E%3D22.19-339933)](https://nodejs.org)
[![Playwright](https://img.shields.io/badge/Playwright-Chromium-2EAD33)](https://playwright.dev)

A [pi](https://pi.dev) extension that gives the agent a **real browser to test web apps**: it opens pages, reads them, fills in forms, clicks, takes screenshots and reports console errors and failed requests.

Ask "check that the signup form works on http://localhost:3000" and the agent tries it as a user would, then tells you what works and what does not.

## Features

- **Reads pages as text** : the accessibility tree, with a reference on each element the agent can act on
- **Sees errors** : new console errors and failed requests are counted after every action
- **Screenshots** : sent to the model as images, or saved to a file when it cannot see them
- **Isolated** : a fresh Chromium with no profile and no cookies from your own browser
- **Works in a container** : detects it and sets the Chromium flags it needs
- **Page content is marked untrusted** : a page cannot pass its text off as a message from the tools
- **Nothing to download at install** : Chromium is fetched on first use, only if you have no browser it can use

## Install

```bash
pi install git:github.com/psychobarge/pi-web-tester
pi -e ./                           # try a local checkout
```

Restart pi or run `/reload` to activate.

On the first browser tool call, pi-web-tester looks for a browser in this order:

1. the executable in `PI_WEB_TESTER_CHROMIUM`, if set;
2. the Chromium managed by Playwright (downloaded by `/browser install`);
3. outside a container, your installed Google Chrome.

If none is found, it offers to download Chromium (~100 MB, once).

## Use

Ask the agent to test a page; it picks the tools on its own.

| Command | What it does |
|---|---|
| `/browser` | Show the browser in use, headless or headed, container detected or not, current page |
| `/browser install` | Download Playwright's Chromium |
| `/browser close` | Close the browser |

### Tools

| Tool | Does |
|---|---|
| `browser_navigate` | Opens a URL (`http`, `https`, `file`), or `back` / `forward`. |
| `browser_snapshot` | Page outline: the accessibility tree as text, with refs such as `[ref=e12]`. |
| `browser_click` | Clicks an element by ref. |
| `browser_type` | Fills a field, optionally presses Enter. |
| `browser_select` | Selects options in a `<select>`. |
| `browser_press_key` | Presses a key (`Escape`, `Control+A`…). |
| `browser_wait_for` | Waits for a text to appear or disappear, or a delay (30 s max). |
| `browser_screenshot` | Viewport, full page or one element, as JPEG. |
| `browser_eval` | Runs JavaScript in the page. |
| `browser_logs` | Console messages, page errors and failed requests since the last call. |
| `browser_close` | Closes the browser; the next call starts a fresh one. |

Actions return the updated outline, so the agent never needs a separate snapshot call. When an action opens a new tab, the agent follows it. JavaScript dialogs are accepted and their text is reported.

The browser starts on the first call and closes with the pi session. If it crashes, the next call starts a new one and says that the page state was lost.

When the model cannot see images, a screenshot is saved to a temporary file that the agent can open with `read`; [pi-deepseek-vision](https://github.com/psychobarge/pi-deepseek-vision) can then describe it.

## Settings

| Variable | Effect |
|---|---|
| `PI_WEB_TESTER_CHROMIUM` | Path of a Chromium or Chrome executable to use. |
| `PI_WEB_TESTER_HEADED=1` | Shows the browser window. Ignored in a container or without a display. |
| `PI_WEB_TESTER_CONTAINER` | `1` or `0` to override container detection (`/.dockerenv`, `/run/.containerenv`). |

## Running pi in a container

In a container, pi-web-tester runs Chromium headless with
`--disable-dev-shm-usage` (Docker's `/dev/shm` is only 64 MB), and with
`--no-sandbox` when running as root. Nothing to add to `docker run`.

Chromium needs system libraries that a slim image does not have. Add them to
your image:

```dockerfile
RUN npx -y playwright@1.66.0 install-deps chromium && rm -rf /var/lib/apt/lists/*
```

Keep the version equal to this package's `playwright-core`. The browser itself
is downloaded on first use into Playwright's cache (`$XDG_CACHE_HOME/ms-playwright`):
put that directory on a volume so it is downloaded only once.

Alternative with no download: install Debian's `chromium` package and set
`PI_WEB_TESTER_CHROMIUM=/usr/bin/chromium`. It may not match Playwright's
expected version.

`localhost` inside the container is the container itself. To test a server
running on your host, use `http://host.docker.internal:<port>` (on Linux, start
the container with `--add-host=host.docker.internal:host-gateway`).

## Develop

```bash
npm install
npm test          # node --test, no build step; browser tests are skipped when no browser is found
npm run typecheck
```

The behaviour is specified in [specs/0001_spec_browser_tools.md](specs/0001_spec_browser_tools.md).

## Known limitations

- **Chromium only**, with a fixed 1280 × 720 viewport: no Firefox, WebKit or mobile sizes.
- **No saved login:** each session starts with no cookies, so the agent has to log in again.
- **Long results are cut:** 20,000 characters for an outline or the logs, 10,000 for `browser_eval`.
- **Downloads are cancelled** and reported; file upload is not supported.

## Changelog

See [CHANGELOG.md](CHANGELOG.md).

## My other pi extensions & tools

| Extension/tool | What it does | Install |
|---|---|---|
| [pi-spec-mode](https://github.com/psychobarge/pi-spec-mode) | Writes feature specs with the agent and keeps them true to the code | `pi install npm:pi-spec-mode` |
| [pi-memory-forge](https://github.com/psychobarge/pi-memory-forge) (beta) | Gives the agent a per-project memory across sessions | `pi install npm:pi-memory-forge@beta` |
| [pi-deepseek-peak](https://github.com/psychobarge/pi-deepseek-peak) | Shows DeepSeek peak-hour status and corrects session prices | `pi install npm:pi-deepseek-peak` |
| [pi-deepseek-vision](https://github.com/psychobarge/pi-deepseek-vision) | Gives DeepSeek vision through a local or remote vision LLM | `pi install npm:pi-deepseek-vision` |
| [pi-sessions](https://github.com/psychobarge/pi-sessions) | Terminal UI for browsing, previewing, resuming and managing Pi sessions | `pipx install pi-sessions-tui` |
| [pi-sandbox](https://github.com/psychobarge/pi-sandbox) | Runs pi in a Docker container on macOS that sees only the folders you allow, API keys hidden behind a proxy | `git clone` + `./install.sh` |
| [pi-sandbox-windows](https://github.com/psychobarge/pi-sandbox-windows) | The Windows version of pi-sandbox | `git clone` + `.\install.ps1` |

## License

MIT
