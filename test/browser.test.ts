// Integration test: needs a browser (managed Chromium, PI_WEB_TESTER_CHROMIUM, or Chrome). Skipped otherwise.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test, type TestContext } from "node:test";
import { chromium } from "playwright-core";
import { BrowserSession, environment, NoBrowserError } from "../src/browser.ts";
import { LIMITS } from "../src/core.ts";
import extension from "../src/index.ts";

const HTML = `<!doctype html><title>Signup</title>
<h1>Signup</h1>
<form onsubmit="event.preventDefault(); document.querySelector('#out').textContent = 'Welcome ' + this.name.value; console.error('boom');">
  <label>Name <input name="name"></label>
  <label>Plan <select name="plan"><option value="free">Free</option><option value="pro">Pro</option></select></label>
  <button>Sign up</button>
</form>
<p id="out"></p>
<button onclick="alert('hello')">Alert</button>
<button onclick="window.open('/popup')">Popup</button>
<img src="/missing.png" alt="">`;

const server = createServer((req, res) => {
  if (req.url === "/") res.writeHead(200, { "content-type": "text/html" }).end(HTML);
  else if (req.url === "/popup") res.writeHead(200, { "content-type": "text/html" }).end("<title>Popup</title><p>In popup</p>");
  else if (req.url === "/slow-popup") setTimeout(() => res.writeHead(200, { "content-type": "text/html" }).end("<p>In slow popup</p>"), 500);
  else if (req.url === "/slow") server.emit("slow"); // never answers
  else res.writeHead(404).end();
});
let base = "";
let s: BrowserSession;
let skip: string | false = false;

before(async () => {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  s = new BrowserSession(environment());
  try {
    await s.ensure();
  } catch (err) {
    if (err instanceof NoBrowserError) skip = "no browser installed";
    else throw err;
  }
});
after(async () => {
  await s?.close();
  server.close();
});

const ref = (outline: string, pattern: RegExp) => {
  const line = outline.split("\n").find((l) => pattern.test(l));
  const r = line?.match(/\[ref=(\w+)\]/)?.[1];
  assert.ok(r, `no ref for ${pattern} in:\n${outline}`);
  return r;
};

test("navigate, type, select, submit, logs, dialog, screenshot, eval", async (t) => {
  if (skip) return t.skip(skip);
  let out = await s.navigate(base);
  assert.match(out, /HTTP 200/);
  assert.match(out, /Title: Signup/);
  assert.match(out, /untrusted/);
  assert.match(out, /failed request/); // the missing image

  out = await s.select(ref(out, /combobox "Plan"/), ["pro"]);
  out = await s.type(ref(out, /textbox "Name"/), "Ada", true);
  assert.match(out, /Welcome Ada/);
  assert.match(out, /1 console error/);

  const logs = s.drainLogs();
  assert.match(logs, /\[console error\] boom/);
  assert.match(logs, /\[request 404\] GET .*missing\.png/);

  out = await s.click(ref(out, /button "Alert"/));
  assert.match(out, /alert dialog was accepted\.\n--- dialog text .*untrusted.*\nhello\n/);

  await assert.rejects(s.click("e9999"), /stale reference/);

  const shot = await s.screenshot();
  assert.equal(shot.data.subarray(0, 2).toString("hex"), "ffd8"); // JPEG
  assert.match(await s.evaluate("document.querySelector('select').value"), /"pro"/);
  assert.match(await s.evaluate("document.body"), /DOM node/);
  assert.match(await s.evaluate("(() => { throw new Error('nope') })()"), /threw: .*nope/);
  await assert.rejects(s.navigate("javascript:alert(1)"), /Refused/);
});

test("follows a popup, then comes back when it closes", async (t) => {
  if (skip) return t.skip(skip);
  let out = await s.navigate(base);
  out = await s.click(ref(out, /button "Popup"/));
  assert.match(out, /Switched to a new tab/);
  assert.match(out, /In popup/);
  out = (await s.evaluate("window.close()")) + (await s.report()); // the note lands in whichever result comes first
  assert.match(out, /The tab closed: back to/);
  assert.match(out, /Title: Signup/);
});

test("browser restarts after a crash", async (t) => {
  if (skip) return t.skip(skip);
  await s.navigate(base);
  await (s as any).browser.close(); // as if Chromium died: the session did not ask for it
  const out = await s.navigate(base);
  assert.match(out, /restarted: the previous page state was lost/);
});

test("every tool reports a restart, even those that do not return an outline", async (t) => {
  if (skip) return t.skip(skip);
  const tools: Record<string, any> = {};
  const on: Record<string, () => Promise<void>> = {};
  extension({
    registerTool: (x: any) => (tools[x.name] = x),
    registerCommand() {},
    on: (name: string, f: any) => (on[name] = f),
  } as any);
  const launch = t.mock.method(chromium, "launch");
  const ctx = { hasUI: false, model: { input: ["image"] } };
  const run = (name: string, params = {}) => tools[name].execute("", params, undefined, undefined, ctx);
  const crash = async () => (await launch.mock.calls.at(-1)!.result!).close();
  t.after(() => on.session_shutdown());

  await run("browser_navigate", { url: base });
  for (const name of ["browser_snapshot", "browser_logs", "browser_screenshot"]) {
    await crash();
    assert.match((await run(name)).content[0].text, /previous page state was lost/, name);
    assert.doesNotMatch((await run(name)).content[0].text ?? "", /state was lost/, name); // said once
  }
  await crash();
  await assert.rejects(run("browser_click", { ref: "e2" }), /state was lost[\s\S]*stale reference/);
});

/** The extension's tools with a fake pi. `launched` holds every browser started through them. */
async function tools(t: TestContext) {
  const registered: Record<string, any> = {};
  const on: Record<string, () => Promise<void>> = {};
  extension({
    registerTool: (x: any) => (registered[x.name] = x),
    registerCommand() {},
    on: (name: string, f: any) => (on[name] = f),
  } as any);
  const launch = t.mock.method(chromium, "launch");
  const ctx = { hasUI: false, model: { input: ["image"] } };
  const launched = () => Promise.all(launch.mock.calls.map((c) => c.result!));
  t.after(async () => {
    await on.session_shutdown();
    for (const b of await launched()) await b.close();
  });
  return {
    launched,
    run: async (name: string, params = {}, signal?: AbortSignal): Promise<string> =>
      (await registered[name].execute("", params, signal, undefined, ctx)).content.map((c: any) => c.text ?? "").join("\n"),
  };
}

test("aborting the first call while the browser starts leaves no extra browser", async (t) => {
  if (skip) return t.skip(skip);
  const { run, launched } = await tools(t);
  const abortedStart = async () => {
    const ac = new AbortController();
    const p = run("browser_navigate", { url: base }, ac.signal);
    ac.abort();
    await assert.rejects(p, /Aborted/);
  };
  await abortedStart();
  await run("browser_logs");
  assert.equal((await launched()).length, 1);
  await run("browser_close");

  await abortedStart();
  await run("browser_close");
  await new Promise((r) => setTimeout(r, 300)); // the aborted call must not start one again
  const all = await launched();
  assert.equal(all.length, 2);
  assert.ok(all.every((b) => !b.isConnected()));
});

test("closing the only tab restarts the browser and leaves none behind", async (t) => {
  if (skip) return t.skip(skip);
  const { run, launched } = await tools(t);
  await run("browser_navigate", { url: base });
  await (await launched())[0].contexts()[0].pages()[0].close();
  assert.match(await run("browser_snapshot"), /previous page state was lost/);
  assert.deepEqual((await launched()).map((b) => b.isConnected()), [false, true]);
});

test("a crashed page is replaced by a fresh browser", async (t) => {
  if (skip) return t.skip(skip);
  const { run, launched } = await tools(t);
  await run("browser_navigate", { url: base });
  const page = (await launched())[0].contexts()[0].pages()[0];
  const crashed = page.waitForEvent("crash");
  page.goto("chrome://crash").catch(() => {});
  await crashed;
  const out = await run("browser_navigate", { url: base });
  assert.match(out, /previous page state was lost[\s\S]*Title: Signup/);
  assert.deepEqual((await launched()).map((b) => b.isConnected()), [false, true]);
});

test("wait_for ignores hidden copies of the text", async (t) => {
  if (skip) return t.skip(skip);
  const page = await s.ensure();
  await page.setContent(`<p hidden>Done</p><p id="x">Done</p>`);
  assert.match(await s.waitFor({ text: "Done" }), /Done/);
  await page.evaluate("setTimeout(() => document.querySelector('#x').remove(), 300)");
  assert.doesNotMatch(await s.waitFor({ textGone: "Done" }), /Done/);
});

test("eval gives up on an expression that never ends", async (t) => {
  if (skip) return t.skip(skip);
  const { actionMs } = LIMITS;
  t.after(() => (LIMITS.actionMs = actionMs));
  LIMITS.actionMs = 300;
  assert.match(await s.evaluate("new Promise(() => {})"), /did not finish within 0.3 s/);
  assert.match(await s.evaluate("1 + 1"), /\n2\n/);
});

test("a click that times out gives the right reason", async (t) => {
  if (skip) return t.skip(skip);
  const page = await s.ensure();
  page.setDefaultTimeout(500);
  t.after(() => page.setDefaultTimeout(LIMITS.actionMs));
  const reason = async (html: string, pattern: RegExp) => {
    await page.setContent(html);
    await assert.rejects(s.click(ref(await s.report(), /button "Go"/)), pattern);
  };
  await reason(`<button>Go</button><div class="overflow-hidden" style="position:fixed;inset:0">x</div>`, /another element covers it/);
  await reason(`<button disabled class="hidden-xs">Go</button>`, /stayed disabled/);
  await page.setContent("<button>Go</button>");
  const go = ref(await s.report(), /button "Go"/);
  await page.evaluate("document.querySelector('button').style.visibility = 'hidden'");
  await assert.rejects(s.click(go), /stayed hidden/);
});

test("aborting a slow navigation leaves the page usable", async (t) => {
  if (skip) return t.skip(skip);
  const { run } = await tools(t);
  await run("browser_navigate", { url: base });
  const ac = new AbortController();
  const requested = new Promise((r) => server.once("slow", r));
  const p = run("browser_navigate", { url: `${base}slow` }, ac.signal);
  await requested;
  ac.abort();
  await assert.rejects(p, /Aborted/);
  assert.match(await run("browser_snapshot"), /Title: Signup/);
});

test("screenshot of an element taller than the limit is refused", async (t) => {
  if (skip) return t.skip(skip);
  const page = await s.ensure();
  await page.setContent(`<button style="height:9000px">Tall</button><button>Small</button>`);
  const out = await s.report();
  await assert.rejects(s.screenshot(ref(out, /button "Tall"/)), /9000 px high.*8000/);
  assert.equal((await s.screenshot(ref(out, /button "Small"/))).mimeType, "image/jpeg");
});

test("browser_close forgets the logs of the closed browser", async (t) => {
  if (skip) return t.skip(skip);
  const { run } = await tools(t);
  await run("browser_navigate", { url: base });
  await run("browser_eval", { expression: "console.error('OLD')" });
  await run("browser_close");
  assert.match(await run("browser_logs"), /No console messages/);
});

test("waits for a new tab whose server is slow to answer", async (t) => {
  if (skip) return t.skip(skip);
  for (const opener of [
    `<button onclick="window.open('/slow-popup')">Go</button>`,
    `<a role="button" target="_blank" rel="noopener" href="/slow-popup">Go</a>`,
  ]) {
    await s.navigate(base);
    await (await s.ensure()).setContent(opener);
    const out = await s.click(ref(await s.report(), /button "Go"/));
    assert.match(out, /Switched to a new tab/, opener);
    assert.match(out, /In slow popup/, opener);
    await (await s.ensure()).close();
    await s.report(); // takes the "tab closed" note
  }
});
