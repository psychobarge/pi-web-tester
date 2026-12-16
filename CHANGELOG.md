# Changelog

## Unreleased

### Security

- A page can no longer pass its own text off as a message from the tools: the markers around page content carry a random id, and page titles, dialog texts, download names and Playwright call logs are now inside them.

### Fixed

- Aborting the first browser call while Chromium starts no longer leaves a second browser running.
- Closing the only tab no longer breaks `browser_snapshot` or leaves a browser running.
- A crashed page no longer makes every following call fail: the browser restarts and the result says so.
- `browser_logs` is limited to 20,000 characters (2,000 per entry), so a page that logs large objects no longer fills the context.
- `browser_wait_for` ignores hidden copies of the text, instead of looking only at the first match.
- `browser_eval` gives up after 10 s instead of waiting forever for a promise that never resolves.
- A click on a covered element is no longer reported as hidden when the page's HTML contains the word "hidden".
- Aborting a slow `browser_navigate` stops the page load, so the next call works.
- `browser_screenshot` refuses an element taller than 8,000 px, the limit that full-page captures already had.
- `browser_close` also clears the logs, so an old error is no longer blamed on the next page.
- A click that opens a new tab waits for it, instead of sometimes returning the old page.
- The status line is cleared when the Chromium download fails.

## 0.1.0

First version.

### Added

- `browser_*` tools that let the agent test a web app in an isolated Chromium: navigate, outline with element references, click, type, select, press a key, wait, screenshot, eval, logs and close.
- Every action returns the updated page outline and a count of new console errors and failed requests.
- Screenshots go to the model as images, or to a temporary file when it cannot see them.
- Browser lookup: `PI_WEB_TESTER_CHROMIUM`, then Playwright's Chromium, then Google Chrome outside containers. When none is found, the download is offered.
- Container support: detection, the Chromium flags it needs, and hints for `localhost` and missing system libraries.
- `/browser` command: state, `install` and `close`.
