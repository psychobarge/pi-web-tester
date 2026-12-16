import assert from "node:assert/strict";
import { test } from "node:test";
import {
  checkUrl, connectionHint, headedMode, isContainer, isMissingBrowser, launchArgs, launchErrorHint, LogBuffer, raceAbort, truncate, fenceCallLog, untrusted,
} from "../src/core.ts";

test("container detection: override, then marker files", () => {
  const none = () => false;
  const docker = (p: string) => p === "/.dockerenv";
  const podman = (p: string) => p === "/run/.containerenv";
  assert.equal(isContainer({}, none), false);
  assert.equal(isContainer({}, docker), true);
  assert.equal(isContainer({}, podman), true);
  assert.equal(isContainer({ PI_WEB_TESTER_CONTAINER: "0" }, docker), false);
  assert.equal(isContainer({ PI_WEB_TESTER_CONTAINER: "1" }, none), true);
});

test("headed only when asked and a display exists", () => {
  assert.deepEqual(headedMode({}, false, "darwin"), { headed: false, ignored: false });
  assert.deepEqual(headedMode({ PI_WEB_TESTER_HEADED: "1" }, false, "darwin"), { headed: true, ignored: false });
  assert.deepEqual(headedMode({ PI_WEB_TESTER_HEADED: "1" }, true, "darwin"), { headed: false, ignored: true });
  assert.deepEqual(headedMode({ PI_WEB_TESTER_HEADED: "1" }, false, "linux"), { headed: false, ignored: true });
  assert.deepEqual(headedMode({ PI_WEB_TESTER_HEADED: "1", DISPLAY: ":0" }, false, "linux"), { headed: true, ignored: false });
});

test("launch flags only in a container or as root", () => {
  assert.deepEqual(launchArgs(false, false), []);
  assert.deepEqual(launchArgs(true, false), ["--disable-dev-shm-usage"]);
  assert.deepEqual(launchArgs(false, true), ["--no-sandbox"]);
  assert.deepEqual(launchArgs(true, true), ["--disable-dev-shm-usage", "--no-sandbox"]);
});

test("URL schemes", () => {
  assert.equal(checkUrl("http://localhost:3000"), undefined);
  assert.equal(checkUrl("https://example.com"), undefined);
  assert.equal(checkUrl("file:///tmp/a.html"), undefined);
  assert.match(checkUrl("javascript:alert(1)")!, /Refused/);
  assert.match(checkUrl("data:text/html,hi")!, /Refused/);
  assert.match(checkUrl("chrome://settings")!, /Refused/);
  assert.match(checkUrl("localhost:3000")!, /forget "http:\/\/"/);
  assert.match(checkUrl("not a url")!, /Invalid URL/);
});

test("truncate", () => {
  assert.equal(truncate("abc", 5, "x"), "abc");
  assert.match(truncate("abcdefgh", 5, "hint"), /^abcde\n… truncated \(3 more characters\): hint$/);
});

test("localhost hint only in a container, for localhost", () => {
  const refused = "page.goto: net::ERR_CONNECTION_REFUSED at http://localhost:3000/";
  assert.match(connectionHint(refused, "http://localhost:3000/", true)!, /host\.docker\.internal:3000/);
  assert.match(connectionHint(refused, "http://127.0.0.1/", true)!, /host\.docker\.internal:<port>/);
  assert.equal(connectionHint(refused, "http://localhost:3000/", false), undefined);
  assert.equal(connectionHint(refused, "http://example.com/", true), undefined);
  assert.equal(connectionHint("net::ERR_NAME_NOT_RESOLVED", "http://localhost/", true), undefined);
});

test("launch errors", () => {
  assert.ok(isMissingBrowser("browserType.launch: Executable doesn't exist at /root/.cache/ms-playwright/..."));
  assert.ok(isMissingBrowser(`Chromium distribution 'chrome' is not found at /opt/google/chrome/chrome`));
  assert.ok(!isMissingBrowser("Target page, context or browser has been closed"));
  assert.match(launchErrorHint("chrome: error while loading shared libraries: libnss3.so: cannot open")!, /libnss3\.so.*install-deps/);
  assert.match(launchErrorHint("Host system is missing dependencies to run browsers")!, /install-deps/);
  assert.equal(launchErrorHint("something else"), undefined);
});

test("log buffer: bounded, new-error summary, drain", () => {
  const b = new LogBuffer(3);
  b.push({ kind: "console", level: "log", text: "a" });
  assert.equal(b.newSummary(), "");
  b.push({ kind: "console", level: "error", text: "b" });
  b.push({ kind: "pageerror", level: "error", text: "c" });
  b.push({ kind: "request", level: "404", text: "GET /x" });
  assert.equal(b.newSummary(), "2 console errors, 1 failed request: call browser_logs");
  assert.equal(b.newSummary(), "");
  const out = b.drain();
  assert.match(out, /^\(1 older entries dropped\)/);
  assert.ok(!out.includes("] a"));
  assert.match(b.drain(), /^No console messages/);
});

test("log buffer: long entries are cut, and the oldest go first when the total is too big", () => {
  const b = new LogBuffer();
  for (let i = 0; i < 100; i++) b.push({ kind: "console", level: "log", text: `n${i} ${"x".repeat(50_000)}` });
  const out = b.drain();
  assert.ok(out.length < 21_000, String(out.length));
  assert.match(out, /^\(9\d older entries dropped\)/);
  assert.match(out, /n99 x/);
  b.push({ kind: "console", level: "log", text: "short" });
  assert.equal(b.drain(), "[console log] short"); // the budget starts again after a drain
});

test("raceAbort stops waiting", async () => {
  const ac = new AbortController();
  const p = raceAbort(new Promise(() => {}), ac.signal);
  ac.abort();
  await assert.rejects(p, /Aborted/);
  await assert.rejects(raceAbort(Promise.reject(new Error("late")), ac.signal), /Aborted/); // no unhandled rejection
  assert.equal(await raceAbort(Promise.resolve(1)), 1);
});

test("page content cannot close its untrusted block", () => {
  const [first, second] = [untrusted("logs", "x"), untrusted("logs", "x")];
  const end = first.split("\n").at(-1)!;
  assert.match(end, /^--- end of logs [0-9a-f-]{36} ---$/);
  assert.ok(first.startsWith(end.replace("end of ", "").slice(0, -4))); // same id on both markers
  assert.ok(!second.includes(end)); // new id each time
  assert.equal(fenceCallLog("no log"), "no log");
  assert.match(fenceCallLog("Timeout\nCall log:\n<p>evil</p>"), /^Timeout\n--- call log .*untrusted.*\nCall log:\n<p>evil<\/p>\n--- end of call log/);
});
