# 0001 Spec: Browser tools for testing web apps

| | |
|---|---|
| Status | Draft |
| Owner | psychobarge |
| Version | 2 |
| Creation date | 2026-12-15 |
| Implementation date | |
| Last verified | 2026-12-16 |

## 1. Problem

Pi can write and run a web app, but it cannot see it. To check a page, a form
or a fix, the agent depends on the user opening a browser and describing what
they see, or it guesses from the source code. JavaScript errors, failed requests
and broken layouts stay invisible to it.

## 2. Goal

The agent opens a page in a real browser, reads it, acts on it as a user would,
and reports what works and what does not, on the host or inside a container.

## 3. Non-goals

- Driving the user's own browser, profile, cookies or logged-in sessions: the
  agent always gets a fresh, isolated browser.
- Generating or running a Playwright test suite: these are interactive tools for
  the agent, not a test framework. The agent can still write `*.spec.ts` files
  with its normal tools.
- Firefox and WebKit: Chromium only.
- Getting around bot detection, CAPTCHAs or website terms of use.
- Testing native mobile apps.

## 4. User experience

1. The user asks: "check that the signup form works on http://localhost:3000".
2. On the first browser tool call, the extension starts a headless Chromium. If
   no browser is available, it asks once whether to download one (about 100 MB),
   or explains which command to run when there is no interactive UI.
3. The agent opens the page and gets back a text outline of the page (headings,
   links, buttons, fields), where each element it can act on has a short
   reference.
4. The agent fills in fields and clicks buttons using those references. After
   each action it gets the updated outline, plus any new console errors or
   failed requests.
5. When the layout matters, the agent takes a screenshot and looks at it.
6. The agent reports what it saw. The browser closes when the pi session ends.

## 5. Rules

### Tools

1. The extension registers these tools, all prefixed `browser_`:

   | Tool | Parameters | Does |
   |---|---|---|
   | `browser_navigate` | `url` | Opens the URL in the current tab. `back` and `forward` are accepted as the URL. |
   | `browser_snapshot` | `ref?` | Returns the page outline, or only the outline under one element. |
   | `browser_click` | `ref` | Clicks the element. |
   | `browser_type` | `ref`, `text`, `submit?` | Replaces the field's content with `text`, then presses Enter if `submit` is true. |
   | `browser_select` | `ref`, `values[]` | Selects options in a `<select>`. |
   | `browser_press_key` | `key` | Presses a key or a combination (`Escape`, `Control+A`). |
   | `browser_wait_for` | `text?`, `textGone?`, `seconds?` | Waits until a text appears, disappears, or a delay passes. At least one is required. |
   | `browser_screenshot` | `ref?`, `fullPage?` | Captures the viewport, the full page, or one element. |
   | `browser_eval` | `expression` | Runs JavaScript in the page and returns its JSON-serialized result. |
   | `browser_logs` | none | Returns console messages, page errors and failed requests (network failures and HTTP 4xx/5xx) since the last call, then clears them. |
   | `browser_close` | none | Closes the browser. The next call starts a fresh one, with no cookies or storage. |

2. The page outline is the accessibility tree as text: role, accessible name,
   state (checked, disabled, expanded...), and a reference such as `[ref=e12]`
   on each element the agent can act on.
3. A reference is valid as long as its element is in the page, even after a new
   outline. An action with an unknown reference, or whose element is gone, fails
   with `stale reference "e12": take a new snapshot` and does nothing.
4. `browser_navigate`, `browser_click`, `browser_type`, `browser_select`,
   `browser_press_key` and `browser_wait_for` return, in this order: the HTTP
   status or the loading warning (`browser_navigate` only), the notes on what
   happened (new tab, dialog, download, restart), the page URL and title, the
   new outline, then a one-line count of new console errors and failed requests
   (only if there are any). The agent never needs a separate snapshot call after
   an action.
5. Actions wait for their element to be visible and enabled, up to the action
   timeout, before acting. An action that times out says which condition failed
   (hidden, disabled, covered by another element).
6. When an action opens a new tab or popup, the extension switches to it and
   says so. When that tab closes, it switches back to the previous one.
7. JavaScript dialogs (`alert`, `confirm`, `prompt`) are accepted automatically,
   and their text is included in the result of the action that triggered them.
8. `browser_navigate` accepts only `http:`, `https:` and `file:` URLs. Other
   schemes (`javascript:`, `chrome:`, `data:`...) are refused.
9. The title, outline, logs, eval results, dialog texts, download names and
   Playwright call logs are page content: each result marks them as untrusted
   page data, not instructions for the agent. The markers carry a random id, so
   that a page cannot forge the end of the block.

### Screenshots

10. When the current model accepts images, `browser_screenshot` returns the image
    in the tool result.
11. When it does not, the screenshot is saved to a temporary file and the result
    gives its path, so that the agent can `read` it. A vision extension that
    describes images read with `read` (such as pi-deepseek-vision) then works
    without changes.

### Browser lifecycle

12. The browser starts on the first `browser_*` call of a session, never at pi
    startup.
13. One browser, one isolated context (no profile, no extensions, no saved
    cookies), and one active tab per pi session. Browser tool calls run one at a
    time, never in parallel.
14. The browser closes when the pi session ends, including on Ctrl-C and when the
    session is switched or reloaded.
15. If the browser or its page crashed, or was closed from outside, the next call starts a new
    one and its result, or its error, says that the page state was lost.
16. A tool call that the user aborts stops waiting at once. The browser stays
    open. An aborted navigation also stops loading, so that it does not block
    the next call.

### Choosing the browser

17. The browser is looked up in this order, and the first one found is used:
    1. the executable in `PI_WEB_TESTER_CHROMIUM`, if set (an error if that
       file does not exist: there is no silent fallback);
    2. the Chromium build managed by Playwright, matching the bundled
       Playwright version;
    3. outside a container only, the installed Google Chrome.
18. When no browser is found, interactive sessions get a confirmation:
    "Download Chromium for browser tools (~100 MB)?", asked at most once per
    session if the user refuses. Without UI, or after a refusal, the tool fails with the command to run (`/browser install`).
19. The download goes to Playwright's default cache directory. On Linux this
    directory follows `XDG_CACHE_HOME`, so in pi-sandbox it lands in the
    persistent volume and is downloaded only once.

### Container and headless mode

20. The extension considers that it runs in a container when
    `PI_WEB_TESTER_CONTAINER=1`, or, if that variable is unset, when
    `/.dockerenv` or `/run/.containerenv` exists. `PI_WEB_TESTER_CONTAINER=0`
    forces "not in a container".
21. The browser is headless by default everywhere. `PI_WEB_TESTER_HEADED=1`
    shows the window. In a container, or on Linux without `DISPLAY` or
    `WAYLAND_DISPLAY`, the setting is ignored, with one warning when there is an
    interactive UI.
22. In a container, Chromium starts with `--disable-dev-shm-usage` (Docker's
    default `/dev/shm` is 64 MB and makes Chromium crash on large pages).
23. When the process runs as root (always the case in pi-sandbox), Chromium
    starts with `--no-sandbox`, because Chromium's sandbox refuses to run as
    root. Outside these two cases, no extra flags are added.
24. In a container, when the navigation to `localhost`, `127.0.0.1` or `[::1]` is
    refused, the error adds: "localhost is the container. If the server runs on your host,
    use http://host.docker.internal:<port>. On Linux, start the container with
    `--add-host=host.docker.internal:host-gateway`." The URL is never rewritten
    automatically, because the server may run in the container.
25. When Chromium fails to start because system libraries are missing, the error
    names the missing library when Chromium gives it, and says: "Install Chromium's system dependencies
    in the image: `npx playwright install-deps chromium`."

### Command

26. `/browser` shows the current state: browser used (with its path when it comes
    from `PI_WEB_TESTER_CHROMIUM`), headless or headed, container detected or not, the extra Chromium flags, and the current
    URL if a browser is open.
27. `/browser install` downloads the managed Chromium and shows its progress:
    the headless shell, or the full Chromium when the browser runs headed.
28. `/browser close` does the same as `browser_close`.

## 6. Feedback

- First launch in a session: a status line "browser: starting Chromium
  (headless)" (or "(headed)"), then "browser: <url>" while a page is open.
- Action results always give the URL and title before the outline, so the agent
  sees a redirection or an unexpected page.
- New errors are counted at the end of every action result ("2 console errors,
  1 failed request: call browser_logs"), so that the agent does not miss a
  silent failure.
- Every error says what the agent can do next: take a new snapshot, use
  `host.docker.internal`, run `/browser install`.

## 7. Numbers and limits

| What | Target | Why that number |
|------|--------|-----------------|
| Viewport | 1280 × 720 | A common laptop size. Fixed: the page cannot resize it, even with `browser_eval` (see Deferred). |
| Navigation timeout | 30 s | Dev servers that compile on the first request are slow. |
| Action timeout | 10 s | Long enough for animations and lazy rendering, short enough for the agent to get a clear answer. |
| Wait for the page to load, or for a new tab to answer, after an action | 5 s each, then the outline is returned as it is | A click that opens a slow page must not block the agent. |
| `browser_wait_for` maximum | 30 s (a longer `seconds` is cut to 30) | Beyond that, it is a bug to report, not something to wait for. |
| Outline size | 20,000 characters (~5k tokens), then truncated with "use `browser_snapshot` with a ref to see more" | Keeps one result from filling the context on large pages. |
| Eval timeout | 10 s, then the result says that the script may still be running | A promise that never resolves must not block the agent. |
| Eval result | 10,000 characters, then truncated | Same reason. |
| Logs kept between two `browser_logs` calls | The last 200 entries, 2,000 characters each and 20,000 in total, with a count of dropped ones | A page that logs in a loop, or logs large objects, must not exhaust memory or fill the context. |
| Screenshot | JPEG, quality 70, viewport or full page capped at 8,000 px high; a taller element is refused | Readable for a model, at a fraction of a PNG's tokens. |
| Managed Chromium download | ~100 MB, once | Size of Playwright's headless shell. |

## 8. Edge cases

- **The page never finishes loading** (a long poll, an open websocket): the
  navigation waits for the `load` event, not for the network to be idle, and
  returns at the timeout with the page as it is and a warning.
- **The element is inside an iframe**: the outline includes same-origin and
  cross-origin iframes, and their references work like any other.
- **The element is in a shadow DOM**: covered by the accessibility tree, nothing
  specific to do.
- **Two pi sessions at once**: each one has its own browser, never shared.
- **The agent navigates away while a dialog is open**: the dialog is accepted
  first (rule 7), so there is never a blocked page.
- **A file download starts**: it is cancelled, and the result says which file
  the page tried to download.
- **`browser_eval` returns something that cannot be serialized**: a DOM node is
  shown as its HTML, anything else (a cycle) as its `String()` form, with a note.
- **`browser_eval` throws**: the result is the error message and stack, not a
  failure of the extension.
- **The model cannot see images and no vision extension is installed**: the
  agent gets the file path and can still describe nothing visual. The outline
  stays its main source.
- **`PI_WEB_TESTER_CHROMIUM` points to a Chromium that is much older or newer
  than the bundled Playwright**: it may work or not. On a launch failure, the
  error mentions the version mismatch, or the missing libraries (rule 25).
- **The server under test runs on the host and listens on `127.0.0.1` only**:
  to check with Docker Desktop. If `host.docker.internal` cannot reach it, the
  documentation says to make it listen on `0.0.0.0`.

## 9. Deferred

- `browser_resize` and device presets for mobile testing.
- File upload (`browser_upload`).
- Network mocking and request interception.
- Several tabs that the agent manages explicitly.
- Recording a trace or a video of the session.
- Keeping cookies between sessions (log in once).
- Connecting to an already running Chrome over CDP (`PI_WEB_TESTER_CDP_URL`),
  for example to watch from the host a browser driven from the container.

## 10. Technical notes

*Not part of the behaviour: what the implementation must respect.*

### Package

- npm package `pi-web-tester`, keyword `pi-package`, entry
  `"pi": { "extensions": ["./src/index.ts"] }`, like pi-spec-mode.
- Dependencies: `playwright-core`, at an **exact** version (no `^`). The managed
  Chromium build is tied to it. The outline and its references use the public
  `ariaSnapshot({ mode: "ai" })` and `getByRef`, but the outline's text format
  may change between versions. Upgrading Playwright is a deliberate change,
  tested against the outline format.
- Peer dependencies: `@earendil-works/pi-coding-agent` and `typebox`, both `*`.
- `playwright-core`, not `playwright`: it does not download browsers at
  `npm install`. Rule 18 decides when to download.
- The download runs Playwright's CLI with `node` from the `PATH`:
  `process.execPath` may be pi itself.

### Pi API used

- `pi.registerTool` with `Type.Object` parameters. Text results are
  `{ type: "text", text }`, screenshots `{ type: "image", data, mimeType }`.
- `pi.registerCommand("browser", ...)` for rules 26 to 28.
- `pi.on("session_shutdown")` closes the browser (rule 14). Playwright itself kills
  the browsers it launched when the process exits, so no extra exit hook.
- The `signal` passed to `execute` is raced against the Playwright call (rule 16).
- The model's image support is read from the context (`ctx.model`) for rules 10
  and 11.

### pi-sandbox (separate change, in its own repository)

- `Dockerfile.pi`: add Chromium's system libraries, which cannot live in the
  volume:

  ```dockerfile
  # System libraries for Playwright's Chromium (the browser itself is downloaded
  # into the persistent volume on first use, by the pi-web-tester extension).
  RUN npx -y playwright@<same exact version as pi-web-tester> install-deps chromium \
    && rm -rf /var/lib/apt/lists/*
  ```

  Expect roughly +250 MB on the image. Alternative, larger but with no download
  at all: `apt-get install chromium` and
  `ENV PI_WEB_TESTER_CHROMIUM=/usr/bin/chromium`, with the risk of a version
  mismatch with Playwright (see Edge cases).
- Nothing to add to `docker run`: `--no-sandbox` and `--disable-dev-shm-usage`
  (rules 22, 23) avoid both `--cap-add SYS_ADMIN` and `--shm-size`.
- Optionally add pi-web-tester to the default extensions in its README.

### Tests

- Unit tests (`node --test`), with no browser: container detection (rule 20),
  launch flags (rules 21 to 23), URL check (rule 8), truncation (section 7),
  error hints (rules 24 and 25), the browser lookup order (rule 17) with a fake
  launcher, and the download question asked once (rule 18).
- Integration tests, skipped when no browser is found, on a local HTML fixture:
  a form (navigate, select, type, submit, logs, dialog, stale reference,
  screenshot, eval), a popup that opens then closes, and a restart after a crash,
  reported by every tool.
- Run the integration test once in the pi-sandbox image, as root, to check
  rules 22 and 23.
