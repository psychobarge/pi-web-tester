// One Playwright browser per pi session (rules 12-16), and the actions the tools call.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { chromium, type Browser, type BrowserContext, type Locator, type Page } from "playwright-core";
import {
  checkUrl, connectionHint, type Env, headedMode, isContainer, isMissingBrowser, launchArgs, launchErrorHint,
  LIMITS, LogBuffer, truncate, untrusted,
} from "./core.ts";

export class NoBrowserError extends Error {
  constructor() {
    super("No browser found for the browser tools. Run `/browser install` to download Chromium (~100 MB).");
  }
}

export interface Environment {
  env: Env;
  container: boolean;
  headed: boolean;
  headedIgnored: boolean;
  args: string[];
}

export function environment(env: Env = process.env): Environment {
  const container = isContainer(env, existsSync);
  const { headed, ignored } = headedMode(env, container, process.platform);
  const isRoot = typeof process.getuid === "function" && process.getuid() === 0;
  return { env, container, headed, headedIgnored: ignored, args: launchArgs(container, isRoot) };
}

/** Rule 17: env executable, then Playwright's managed Chromium, then installed Chrome (outside containers). */
export async function launchBrowser(e: Environment): Promise<{ browser: Browser; label: string }> {
  const custom = e.env.PI_WEB_TESTER_CHROMIUM;
  const opts = { headless: !e.headed, args: e.args };
  const attempt = async (extra: object, label: string) => {
    try {
      return { browser: await chromium.launch({ ...opts, ...extra }), label };
    } catch (err: any) {
      const msg = String(err?.message ?? err);
      if (!custom && isMissingBrowser(msg)) return undefined;
      const hint = launchErrorHint(msg) ??
        (custom && `It may be too old or too new for Playwright ${playwrightVersion()} (expects Chromium ${expectedChromium()}).`);
      throw new Error(`Chromium failed to start (${label}): ${msg.split("\n")[0]}${hint ? `\n${hint}` : ""}`);
    }
  };
  if (custom) {
    if (!existsSync(custom)) throw new Error(`PI_WEB_TESTER_CHROMIUM points to ${custom}, which does not exist.`);
    return (await attempt({ executablePath: custom }, custom))!; // never undefined with a custom path
  }
  const managed = await attempt({}, "Playwright Chromium");
  if (managed) return managed;
  if (!e.container) {
    const chrome = await attempt({ channel: "chrome" }, "Google Chrome");
    if (chrome) return chrome;
  }
  throw new NoBrowserError();
}

const req = createRequire(import.meta.url);
const pwDir = () => dirname(req.resolve("playwright-core/package.json"));
export const playwrightVersion = (): string => req("playwright-core/package.json").version;
const expectedChromium = (): string =>
  req(join(pwDir(), "browsers.json")).browsers.find((b: any) => b.name === "chromium")?.browserVersion ?? "?";

/** Rules 18-19, 27. Uses `node` from PATH: inside pi-bolt, process.execPath is pi, not node. */
export function installChromium(headed: boolean, onLine: (line: string) => void): Promise<void> {
  const target = headed ? "chromium" : "chromium-headless-shell";
  return new Promise((resolve, reject) => {
    const child = spawn("node", [join(pwDir(), "cli.js"), "install", target], { stdio: ["ignore", "pipe", "pipe"] });
    let tail = "";
    const read = (b: Buffer) => {
      for (const line of b.toString().replace(/\x1b\[[0-9;]*m/g, "").split(/[\r\n]+/)) {
        if (!line.trim()) continue;
        tail = line;
        onLine(line.trim());
      }
    };
    child.stdout.on("data", read);
    child.stderr.on("data", read);
    child.on("error", (err) => reject(new Error(`Could not run node to install Chromium: ${err.message}`)));
    child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`Chromium install failed (exit ${code}): ${tail}`))));
  });
}

export interface Shot {
  data: Buffer;
  mimeType: "image/jpeg";
}

export class BrowserSession {
  private browser?: Browser;
  private context?: BrowserContext;
  private pages: Page[] = [];
  private notes: string[] = [];
  private lost = false;
  private starting?: Promise<Page>;
  private opening?: Promise<unknown>;
  label = "";
  logs = new LogBuffer();

  readonly env: Environment;

  constructor(env: Environment) {
    this.env = env;
  }

  get open() {
    return !!this.browser;
  }
  get page(): Page | undefined {
    return this.pages[this.pages.length - 1];
  }

  async ensure(): Promise<Page> {
    if (this.browser && this.page) return this.page;
    // Shared: an aborted call leaves its start running, and the next call or close() must find it.
    this.starting ??= this.start().finally(() => (this.starting = undefined));
    return this.starting;
  }

  private async start(): Promise<Page> {
    if (this.browser) {
      // Still running, but with no tab left.
      const old = this.browser;
      this.reset();
      this.lost = true;
      await old.close().catch(() => {});
    }
    const { browser, label } = await launchBrowser(this.env);
    this.browser = browser;
    this.label = label;
    browser.on("disconnected", () => {
      if (this.browser !== browser) return; // closed on purpose
      this.reset();
      this.lost = true;
    });
    // acceptDownloads false: downloads are cancelled, the "download" event still tells us about them.
    this.context = await browser.newContext({ viewport: LIMITS.viewport, acceptDownloads: false });
    this.context.setDefaultTimeout(LIMITS.actionMs);
    this.context.setDefaultNavigationTimeout(LIMITS.navigationMs);
    // First page before the listener: the "page" event also fires for newPage().
    const first = await this.context.newPage();
    this.track(first);
    await this.watchOpening(first);
    this.context.on("page", (p) => {
      this.track(p);
      this.watchOpening(p).catch(() => {}); // the tab may already be closed
      this.notes.push(`Switched to a new tab opened by the page: ${p.url() || "(loading)"}`);
    });
    if (this.lost) {
      this.lost = false;
      this.notes.push("The browser had stopped and was restarted: the previous page state was lost.");
    }
    return this.page!;
  }

  /** Playwright's "page" event waits for the new tab's server to answer; Chromium says at once that a tab is opening. */
  private async watchOpening(p: Page) {
    const context = p.context();
    const cdp = await context.newCDPSession(p);
    cdp.on("Page.windowOpen", () => {
      this.opening = context.waitForEvent("page", { timeout: LIMITS.loadMs }).catch(() => {});
    });
    await cdp.send("Page.enable");
  }

  private track(p: Page) {
    this.pages.push(p);
    p.on("console", (m) => {
      // Chromium's own echo of a failed request: already logged as a request entry.
      if (m.text().startsWith("Failed to load resource:")) return;
      this.logs.push({ kind: "console", level: m.type(), text: m.text() });
    });
    p.on("pageerror", (err) => this.logs.push({ kind: "pageerror", level: "error", text: err.stack || err.message }));
    p.on("requestfailed", (r) =>
      this.logs.push({ kind: "request", level: "failed", text: `${r.method()} ${r.url()} — ${r.failure()?.errorText ?? ""}` }),
    );
    p.on("response", (r) => {
      if (r.status() >= 400) this.logs.push({ kind: "request", level: String(r.status()), text: `${r.request().method()} ${r.url()}` });
    });
    p.on("dialog", (d) => {
      this.notes.push(`A ${d.type()} dialog was accepted.\n${untrusted("dialog text", truncate(d.message(), LIMITS.noteChars, "end of the text not shown"))}`);
      d.accept().catch(() => {});
    });
    p.on("download", (d) => this.notes.push(`The page tried to download a file: cancelled.\n${untrusted("file name", d.suggestedFilename())}`));
    // The browser survives a page crash, but the page is unusable: with no tab left, the next call restarts.
    p.on("crash", () => {
      if (this.pages.includes(p)) this.pages = [];
    });
    p.on("close", () => {
      const wasActive = this.page === p;
      this.pages = this.pages.filter((x) => x !== p);
      if (wasActive && this.page) this.notes.push(`The tab closed: back to ${this.page.url()}`);
    });
  }

  async close() {
    await this.starting?.catch(() => {});
    const b = this.browser;
    this.reset();
    this.lost = false;
    await b?.close().catch(() => {});
    // Not in reset(): after a crash, the logs say what happened.
    this.notes = [];
    this.logs = new LogBuffer();
  }

  private reset() {
    this.browser = undefined;
    this.context = undefined;
    this.pages = [];
  }

  // ---------- actions ----------

  private async locate(ref: string): Promise<Locator> {
    const page = await this.ensure();
    const loc = page.getByRef(ref);
    if ((await loc.count().catch(() => 0)) === 0) throw new Error([...this.drainNotes(), `stale reference "${ref}": take a new snapshot.`].join("\n"));
    return loc;
  }

  /** Rule 5: say which condition failed instead of a bare timeout. */
  private async act(ref: string, fn: (l: Locator) => Promise<unknown>): Promise<string> {
    const loc = await this.locate(ref);
    try {
      await fn(loc);
    } catch (err: any) {
      const msg = String(err?.message ?? err);
      if (!/Timeout/i.test(msg)) throw err;
      // Whole phrases: the message quotes the page's HTML, where "hidden" or "disabled" may be a class name.
      const why = /intercepts pointer events/.test(msg) ? "another element covers it"
        : /element is not visible/.test(msg) ? "the element stayed hidden"
        : /element is not enabled/.test(msg) ? "the element stayed disabled"
        : "the element never became actionable";
      throw new Error(`Timed out after ${LIMITS.actionMs / 1000} s on ${ref}: ${why}.\n${msg.split("\n").slice(0, 6).join("\n")}`);
    }
    return this.report();
  }

  /** Rule 4: URL, title, outline, then the new-errors line. */
  async report(): Promise<string> {
    await this.opening;
    this.opening = undefined;
    const page = await this.ensure();
    await page.waitForLoadState("load", { timeout: LIMITS.loadMs }).catch(() => {});
    const parts = [...this.drainNotes(), `URL: ${page.url()}`, await this.outline()];
    const summary = this.logs.newSummary();
    if (summary) parts.push(summary);
    return parts.join("\n");
  }

  drainNotes(): string[] {
    const n = this.notes;
    this.notes = [];
    return n;
  }

  /** The page title, then the outline of the page or of one element. */
  async outline(ref?: string): Promise<string> {
    // Not ensure(): an aborted action still running after close() must not start a browser.
    const target = ref ? await this.locate(ref) : this.page;
    if (!target) throw new Error("The browser stopped during this action. Call browser_navigate to start again.");
    const title = truncate((await this.page?.title().catch(() => "")) ?? "", LIMITS.noteChars, "end of the title not shown");
    const yaml = await target.ariaSnapshot({ mode: "ai" });
    return untrusted("page outline", `Title: ${title}\n${truncate(yaml, LIMITS.outlineChars, "use browser_snapshot with a ref to see more")}`);
  }

  async navigate(url: string): Promise<string> {
    const page = await this.ensure();
    if (url === "back" || url === "forward") {
      await (url === "back" ? page.goBack() : page.goForward());
      return this.report();
    }
    const bad = checkUrl(url);
    if (bad) throw new Error(bad);
    let status = "";
    try {
      const res = await page.goto(url, { waitUntil: "load" });
      if (res) status = `HTTP ${res.status()}`;
    } catch (err: any) {
      const msg = String(err?.message ?? err);
      if (/Timeout/i.test(msg)) {
        status = `Warning: the page did not finish loading within ${LIMITS.navigationMs / 1000} s; showing it as it is.`;
      } else {
        const hint = connectionHint(msg, url, this.env.container);
        throw new Error(`${msg.split("\n")[0]}${hint ? `\n${hint}` : ""}`);
      }
    }
    const r = await this.report();
    return status ? `${status}\n${r}` : r;
  }

  /** A pending navigation blocks every later action on the page. */
  async stopLoading() {
    const page = this.page;
    if (!page) return;
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Page.stopLoading");
    await cdp.detach();
  }

  click(ref: string) {
    return this.act(ref, (l) => l.click());
  }

  type(ref: string, text: string, submit?: boolean) {
    return this.act(ref, async (l) => {
      await l.fill(text);
      if (submit) await l.press("Enter");
    });
  }

  select(ref: string, values: string[]) {
    return this.act(ref, (l) => l.selectOption(values));
  }

  async pressKey(key: string) {
    const page = await this.ensure();
    await page.keyboard.press(key);
    return this.report();
  }

  async waitFor(p: { text?: string; textGone?: string; seconds?: number }) {
    const page = await this.ensure();
    const max = LIMITS.waitMaxS * 1000;
    if (p.seconds !== undefined) await page.waitForTimeout(Math.min(Math.max(p.seconds, 0) * 1000, max));
    const visible = (text: string) => page.getByText(text).filter({ visible: true }).first();
    if (p.text) await visible(p.text).waitFor({ state: "visible", timeout: max });
    if (p.textGone) await visible(p.textGone).waitFor({ state: "hidden", timeout: max });
    return this.report();
  }

  async screenshot(ref?: string, fullPage?: boolean): Promise<Shot> {
    const page = await this.ensure();
    const common = { type: "jpeg" as const, quality: LIMITS.screenshotQuality };
    if (ref) {
      const loc = await this.locate(ref);
      const height = Math.round((await loc.boundingBox())?.height ?? 0);
      if (height > LIMITS.screenshotMaxHeight)
        throw new Error(`${ref} is ${height} px high, the limit is ${LIMITS.screenshotMaxHeight}: use the ref of a smaller element inside it, or fullPage.`);
      return { data: await loc.screenshot(common), mimeType: "image/jpeg" };
    }
    let clip;
    if (fullPage) {
      const h = await page.evaluate(() => document.documentElement.scrollHeight).catch(() => 0);
      if (h > LIMITS.screenshotMaxHeight) clip = { x: 0, y: 0, width: LIMITS.viewport.width, height: LIMITS.screenshotMaxHeight };
    }
    return { data: await page.screenshot({ ...common, fullPage, clip }), mimeType: "image/jpeg" };
  }

  /** Evaluated through CDP (not `eval` in the page), so a strict CSP does not block it. */
  async evaluate(expression: string): Promise<string> {
    const page = await this.ensure();
    const run = async (): Promise<string> => {
      const handle = await page.evaluateHandle(expression);
      const text = await handle.evaluate((v: any) => {
        if (v === undefined) return "undefined";
        if (typeof Node !== "undefined" && v instanceof Node)
          return `${(v as Element).outerHTML ?? String(v)}\n(note: a DOM node, shown as HTML)`;
        try {
          return JSON.stringify(v, null, 2) ?? String(v);
        } catch {
          return `${String(v)}\n(note: not serializable to JSON, shown with String())`;
        }
      });
      handle.dispose().catch(() => {});
      return text;
    };
    // Playwright has no timeout for evaluate.
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<string>((resolve) => {
      timer = setTimeout(resolve, LIMITS.actionMs,
        `The expression did not finish within ${LIMITS.actionMs / 1000} s. It may still be running: if the page no longer responds, call browser_close.`);
    });
    const out = await Promise.race([run().catch((err) => `The expression threw: ${err?.message ?? err}`), late]);
    clearTimeout(timer);
    const parts = [...this.drainNotes(), untrusted("eval result", truncate(out, LIMITS.evalChars, "return a smaller value"))];
    return parts.join("\n");
  }

  drainLogs(): string {
    return untrusted("browser logs", this.logs.drain());
  }
}

/** Rule 11: a file the agent can `read`. */
export function saveShot(shot: Shot): string {
  const dir = join(tmpdir(), "pi-web-tester");
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `screenshot-${Date.now()}.jpg`);
  writeFileSync(path, shot.data);
  return path;
}
