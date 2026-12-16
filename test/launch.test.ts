// Browser lookup and download question, with a fake launcher: no browser needed.
import assert from "node:assert/strict";
import { beforeEach, mock, test } from "node:test";
import { chromium } from "playwright-core";
import { type Environment, launchBrowser, NoBrowserError } from "../src/browser.ts";
import extension from "../src/index.ts";

const e = (over: Partial<Environment> = {}): Environment => ({
  env: {}, container: false, headed: false, headedIgnored: false, args: [], ...over,
});
const missing = () => Promise.reject(new Error("browserType.launch: Executable doesn't exist at /x"));
let tried: string[] = [];
let found = "";
let failure: Error | undefined;

mock.method(chromium, "launch", (o: any) => {
  const which = o.executablePath ?? o.channel ?? "managed";
  tried.push(which);
  if (failure) return Promise.reject(failure);
  return which === found ? Promise.resolve({}) : missing();
});
beforeEach(() => {
  tried = [];
  found = "";
  failure = undefined;
});

test("lookup order: env executable, managed Chromium, Chrome outside containers", async () => {
  found = process.execPath; // any file that exists
  await launchBrowser(e({ env: { PI_WEB_TESTER_CHROMIUM: process.execPath } }));
  assert.deepEqual(tried, [process.execPath]);

  tried = [];
  await assert.rejects(launchBrowser(e({ env: { PI_WEB_TESTER_CHROMIUM: "/does/not/exist" } })), /does not exist/);
  assert.deepEqual(tried, []); // no silent fallback

  found = "managed";
  await launchBrowser(e());
  assert.deepEqual(tried, ["managed"]);

  tried = [];
  found = "chrome";
  await launchBrowser(e());
  assert.deepEqual(tried, ["managed", "chrome"]);

  tried = [];
  await assert.rejects(launchBrowser(e({ container: true })), NoBrowserError);
  assert.deepEqual(tried, ["managed"]);
});

test("env executable: missing libraries hint, else version mismatch", async () => {
  const custom = e({ env: { PI_WEB_TESTER_CHROMIUM: process.execPath } });
  failure = new Error("browserType.launch: closed\nchrome: error while loading shared libraries: libnss3.so: cannot open");
  await assert.rejects(launchBrowser(custom), /libnss3\.so.*install-deps/);
  failure = new Error("browserType.launch: closed");
  await assert.rejects(launchBrowser(custom), /too old or too new/);
});

test("a refused download is not offered again in the session", async () => {
  const tools: Record<string, any> = {};
  const on: Record<string, () => Promise<void>> = {};
  extension({
    registerTool: (t: any) => (tools[t.name] = t),
    registerCommand() {},
    on: (name: string, f: any) => (on[name] = f),
  } as any);
  let asked = 0;
  const ctx = { hasUI: true, ui: { setStatus() {}, notify() {}, confirm: async () => (asked++, false) } };
  const call = () => assert.rejects(tools.browser_logs.execute("", {}, undefined, undefined, ctx), NoBrowserError);
  await call();
  await call();
  assert.equal(asked, 1);
  await on.session_shutdown();
  await call();
  assert.equal(asked, 2);
  assert.ok(Object.values(tools).every((t) => t.executionMode === "sequential"));
});

test("a failed download clears the status line", async (t) => {
  const tools: Record<string, any> = {};
  extension({ registerTool: (x: any) => (tools[x.name] = x), registerCommand() {}, on() {} } as any);
  const { PATH } = process.env;
  t.after(() => (process.env.PATH = PATH));
  process.env.PATH = "/nonexistent"; // no `node` to run the installer
  let status: string | undefined;
  const ctx = { hasUI: true, ui: { setStatus: (_: string, v?: string) => (status = v), notify() {}, confirm: async () => true } };
  await assert.rejects(tools.browser_logs.execute("", {}, undefined, undefined, ctx), /Could not run node/);
  assert.equal(status, undefined);
});
