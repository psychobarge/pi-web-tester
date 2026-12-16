import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { BrowserSession, environment, installChromium, NoBrowserError, saveShot, type Shot } from "./browser.ts";
import { fenceCallLog, raceAbort } from "./core.ts";

export default function (pi: ExtensionAPI) {
  const env = environment();
  let session = new BrowserSession(env);
  let warnedHeaded = false;
  let declined = false;

  const status = (ctx: ExtensionContext, text: string | undefined) => {
    if (ctx.hasUI) ctx.ui.setStatus("browser", text);
  };

  async function install(ctx: ExtensionContext) {
    await installChromium(env.headed, (line) => status(ctx, `browser: ${line.slice(0, 80)}`));
    status(ctx, undefined);
  }

  /** Starts the browser on first use (rule 12), offering the download once when none is found (rule 18). */
  async function ready(ctx: ExtensionContext, signal?: AbortSignal) {
    if (session.page) return;
    if (env.headedIgnored && !warnedHeaded && ctx.hasUI) {
      warnedHeaded = true;
      ctx.ui.notify("PI_WEB_TESTER_HEADED=1 ignored: no display here (container or no DISPLAY). Running headless.", "warning");
    }
    status(ctx, `browser: starting Chromium (${env.headed ? "headed" : "headless"})`);
    try {
      await session.ensure();
    } catch (err) {
      if (!(err instanceof NoBrowserError) || !ctx.hasUI || declined) {
        status(ctx, undefined);
        throw err;
      }
      const ok = await ctx.ui.confirm("Browser tools", "Download Chromium for browser tools (~100 MB)?");
      if (!ok) {
        declined = true;
        status(ctx, undefined);
        throw err;
      }
      await install(ctx);
      signal?.throwIfAborted();
      await session.ensure();
    }
  }

  type Run = (s: BrowserSession, params: any, ctx: ExtensionContext) => Promise<string | { image: Shot }>;

  function tool(name: string, label: string, description: string, parameters: any, run: Run) {
    pi.registerTool({
      name,
      label,
      description,
      parameters,
      // pi runs tool calls in parallel by default: two first calls would start two browsers.
      executionMode: "sequential",
      async execute(_id, params, signal, _onUpdate, ctx) {
        const out = await raceAbort(
          (async () => {
            await ready(ctx, signal);
            signal?.throwIfAborted();
            return run(session, params, ctx);
          })(),
          signal,
        ).catch(async (err) => {
          if (signal?.aborted && name === "browser_navigate") await session.stopLoading().catch(() => {});
          if (err instanceof Error) err.message = fenceCallLog(err.message);
          throw err;
        });
        status(ctx, session.page ? `browser: ${session.page.url()}` : undefined);
        // Notes the action did not report itself (snapshot, logs, screenshot), such as a restart (rule 15).
        const notes = session.drainNotes().map((text) => ({ type: "text" as const, text }));
        if (typeof out === "string") return { content: [...notes, { type: "text", text: out }], details: {} };
        const { data, mimeType } = out.image;
        // Rules 10-11: the image itself when the model can see it, else a file to `read`.
        if (ctx.model?.input.includes("image"))
          return { content: [...notes, { type: "image", data: data.toString("base64"), mimeType }], details: {} };
        const path = saveShot(out.image);
        return {
          content: [...notes, { type: "text", text: `Screenshot saved to ${path}. This model cannot see images in tool results: use the read tool on that file.` }],
          details: {},
        };
      },
    });
  }

  const Ref = Type.String({ description: "Element reference from the latest outline, such as e12" });

  tool(
    "browser_navigate",
    "Browser: open",
    "Open a URL (http, https or file) in the browser, or pass `back` / `forward`. Returns the URL, title and page outline with element refs.",
    Type.Object({ url: Type.String({ description: "Full URL, or back / forward" }) }),
    (s, p) => s.navigate(p.url),
  );
  tool(
    "browser_snapshot",
    "Browser: outline",
    "Return the page outline (accessibility tree as text) with element refs, or only the part under one ref.",
    Type.Object({ ref: Type.Optional(Ref) }),
    async (s, p) => `URL: ${s.page!.url()}\n${await s.outline(p.ref)}`,
  );
  tool("browser_click", "Browser: click", "Click an element by ref. Returns the updated outline.", Type.Object({ ref: Ref }), (s, p) => s.click(p.ref));
  tool(
    "browser_type",
    "Browser: type",
    "Replace the content of a field with text, then press Enter if submit is true. Returns the updated outline.",
    Type.Object({ ref: Ref, text: Type.String(), submit: Type.Optional(Type.Boolean()) }),
    (s, p) => s.type(p.ref, p.text, p.submit),
  );
  tool(
    "browser_select",
    "Browser: select",
    "Select one or more options of a <select> element, by value or label. Returns the updated outline.",
    Type.Object({ ref: Ref, values: Type.Array(Type.String(), { minItems: 1 }) }),
    (s, p) => s.select(p.ref, p.values),
  );
  tool(
    "browser_press_key",
    "Browser: key",
    "Press a key or combination on the focused element, such as Escape, Enter, Tab or Control+A. Returns the updated outline.",
    Type.Object({ key: Type.String() }),
    (s, p) => s.pressKey(p.key),
  );
  tool(
    "browser_wait_for",
    "Browser: wait",
    "Wait until a text appears, a text disappears, or a number of seconds passes (30 s maximum). Returns the updated outline.",
    Type.Object({
      text: Type.Optional(Type.String()),
      textGone: Type.Optional(Type.String()),
      seconds: Type.Optional(Type.Number()),
    }),
    (s, p) => {
      if (p.text === undefined && p.textGone === undefined && p.seconds === undefined)
        throw new Error("Give text, textGone or seconds.");
      return s.waitFor(p);
    },
  );
  tool(
    "browser_screenshot",
    "Browser: screenshot",
    "Capture the viewport, the full page, or one element. Use it to check layout and visual rendering; prefer the outline to read the page.",
    Type.Object({ ref: Type.Optional(Ref), fullPage: Type.Optional(Type.Boolean()) }),
    async (s, p) => ({ image: await s.screenshot(p.ref, p.fullPage) }),
  );
  tool(
    "browser_eval",
    "Browser: eval",
    "Run a JavaScript expression in the page and return its JSON-serialized result. Promises are awaited, 10 s maximum.",
    Type.Object({ expression: Type.String() }),
    (s, p) => s.evaluate(p.expression),
  );
  tool(
    "browser_logs",
    "Browser: logs",
    "Return console messages, page errors and failed requests (HTTP 4xx/5xx or network failures) since the last call, then clear them.",
    Type.Object({}),
    async (s) => s.drainLogs(),
  );

  pi.registerTool({
    name: "browser_close",
    label: "Browser: close",
    description: "Close the browser. The next browser tool starts a fresh one, with no cookies or storage.",
    parameters: Type.Object({}),
    executionMode: "sequential",
    async execute(_id, _p, _signal, _onUpdate, ctx) {
      await session.close();
      status(ctx, undefined);
      return { content: [{ type: "text", text: "Browser closed." }], details: {} };
    },
  });

  pi.registerCommand("browser", {
    description: "Browser tools: state, `install` (download Chromium), `close`",
    getArgumentCompletions: (prefix) =>
      ["install", "close"].filter((a) => a.startsWith(prefix)).map((a) => ({ value: a, label: a })),
    handler: async (args, ctx) => {
      const sub = args.trim();
      if (sub === "close") {
        await session.close();
        status(ctx, undefined);
        ctx.ui.notify("Browser closed.", "info");
      } else if (sub === "install") {
        try {
          await install(ctx);
          ctx.ui.notify("Chromium installed.", "info");
        } catch (err: any) {
          status(ctx, undefined);
          ctx.ui.notify(err.message, "error");
        }
      } else {
        const lines = [
          `Browser: ${session.open ? session.label : "not started"}`,
          `Mode: ${env.headed ? "headed" : "headless"}${env.headedIgnored ? " (PI_WEB_TESTER_HEADED ignored: no display)" : ""}`,
          `Container: ${env.container ? "yes" : "no"}`,
          `Chromium flags: ${env.args.join(" ") || "none"}`,
        ];
        if (session.page) lines.push(`Page: ${session.page.url()}`);
        ctx.ui.notify(lines.join("\n"), "info");
      }
    },
  });

  // Rule 14. Playwright also kills the browsers it launched when the process exits.
  pi.on("session_shutdown", async () => {
    await session.close();
    session = new BrowserSession(env);
    declined = false;
  });
}
