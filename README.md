# pi-web-tester

A pi extension that gives the agent a real
browser to test web apps: it opens pages, reads them, fills in forms, clicks,
takes screenshots and reports console errors and failed requests.

Built on Playwright, Chromium only, headless by default. Works on your machine
and inside a container.

## Install

```
pi install npm:pi-web-tester
```

The browser is not downloaded at install time. On the first browser tool call,
pi-web-tester looks for one in this order:

1. the executable in `PI_WEB_TESTER_CHROMIUM`, if set;
2. the Chromium managed by Playwright (downloaded by `/browser install`);
3. outside a container, your installed Google Chrome.

If none is found, it offers to download Chromium (~100 MB, once).

## Tools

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

Every action returns the updated outline, so the agent never needs a separate
snapshot call, plus a one-line count of new errors when there are any.

Screenshots go to the model as images when it supports them. Otherwise they are
saved to a temporary file that the agent can open with `read` (which lets a
vision extension such as pi-deepseek-vision describe them).

The browser is isolated: no profile, no cookies from your own browser. It
starts on the first call and closes with the pi session.

## Command

- `/browser`: browser in use, headless or headed, container detected or not, current page.
- `/browser install`: downloads Playwright's Chromium.
- `/browser close`: closes the browser.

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

## Development

```
npm install
npm test        # unit tests, plus an integration test when a browser is found
npm run typecheck
```

The spec is in [doc/spec/0001_spec_browser_tools.md](doc/spec/0001_spec_browser_tools.md).

## Changelog

See [CHANGELOG.md](CHANGELOG.md).

## License

MIT
