import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import * as playwright from "playwright";
import type { Page } from "playwright";
import { checkA11y } from "./checks/a11y.js";
import { checkLayout } from "./checks/layout.js";
import { checkTokens, mergeTokens, type TokensResult } from "./checks/tokens.js";
import {
  DEFAULT_PROPS, DEFAULT_SCHEMES, DEFAULT_VIEWPORTS,
  type Report, type RunOptions,
} from "./types.js";

export async function run(options: RunOptions): Promise<Report> {
  const o = {
    scope: "body",
    viewports: DEFAULT_VIEWPORTS,
    schemes: DEFAULT_SCHEMES,
    browser: "chromium" as const,
    wait: "250",
    props: DEFAULT_PROPS,
    ignore: [] as string[],
    includeThirdParty: false,
    strictTokens: false,
    tokens: true,
    layout: true,
    a11y: true,
    out: "ui-assert-out",
    failOn: "error" as const,
    // The CLI passes every flag, so drop the unset ones or they beat the defaults.
    ...(Object.fromEntries(
      Object.entries(options).filter(([, v]) => v !== undefined),
    ) as RunOptions),
  };

  validate(o);

  const startedAt = new Date();
  const t0 = Date.now();
  const browser = await playwright[o.browser].launch();
  // Reduced motion from the first paint, so intro animations are not caught half way.
  const context = await browser.newContext({ reducedMotion: "reduce" });
  const page = await context.newPage();

  const report: Report = {
    url: o.url,
    browser: o.browser,
    startedAt: startedAt.toISOString(),
    durationMs: 0,
    matrix: { viewports: o.viewports, schemes: o.schemes },
    summary: { errors: 0, warnings: 0, passed: true, failOn: o.failOn },
  };

  try {
    // HMR websockets and polling keep a dev server's network busy forever, so
    // networkidle may never fire; `load` is good enough to carry on with.
    const res = await page
      .goto(o.url, { waitUntil: "networkidle", timeout: 10_000 })
      .catch(() => page.goto(o.url, { waitUntil: "load" }));
    // goto resolves on 4xx/5xx too; a verdict on an error page would be meaningless.
    if (res && !res.ok()) {
      throw new Error(`${o.url} responded ${res.status()} ${res.statusText()}`.trim());
    }
    await settle(page, o.wait);

    const problem = await page.evaluate(selectorProblem, o);
    if (problem) throw new Error(`${problem} on ${o.url}`);
    await scrollThrough(page);

    let tokens: TokensResult | undefined;
    const layoutCells: NonNullable<Report["layout"]>["cells"] = [];
    const a11yCells: NonNullable<Report["a11y"]>["cells"] = [];
    let outMade = false;

    for (const viewport of o.viewports) {
      const [w, h] = viewport.split("x").map(Number);
      for (const scheme of o.schemes) {
        await page.setViewportSize({ width: w ?? 1280, height: h ?? 800 });
        await page.emulateMedia({ colorScheme: scheme as (typeof SCHEMES)[number] });
        if (o.themeAttr) {
          await page.evaluate(
            ([name, value]) => document.documentElement.setAttribute(name!, value!),
            [o.themeAttr, scheme],
          );
        }
        await page.waitForTimeout(100);
        await settle(page, o.wait);

        if (o.tokens) {
          const cellTokens = await checkTokens(page, o);
          tokens = tokens ? mergeTokens(tokens, cellTokens) : cellTokens;
        }

        if (o.layout) {
          const cell: (typeof layoutCells)[number] = {
            viewport, scheme, ...(await checkLayout(page, o)),
          };
          if (cell.findings.some((f) => f.severity === "error")) {
            if (!outMade) {
              await mkdir(o.out, { recursive: true });
              outMade = true;
            }
            cell.screenshot = join(o.out, `${viewport}-${scheme}.png`);
            await page.screenshot({ fullPage: false, path: cell.screenshot });
          }
          layoutCells.push(cell);
        }

        if (o.a11y) {
          a11yCells.push({ viewport, scheme, ...(await checkA11y(page, o)) });
        }
      }
    }

    if (tokens) report.tokens = tokens;
    if (o.layout) report.layout = { cells: layoutCells };
    if (o.a11y) report.a11y = { cells: a11yCells };
  } finally {
    await browser.close();
  }

  report.durationMs = Date.now() - t0;
  report.summary = summarise(report, o.failOn);
  return report;
}

const SCHEMES = ["light", "dark", "no-preference"] as const;
const BROWSERS = ["chromium", "firefox", "webkit"];
const FAIL_ON = ["error", "warning", "none"];

// Options arrive untyped from flags, config files and MCP calls; reject bad ones
// before launching a browser rather than failing deep inside Playwright.
function validate(o: { viewports: string[]; schemes: string[]; browser: string; failOn: string }) {
  if (!o.viewports.length) throw new Error("no viewports given");
  if (!o.schemes.length) throw new Error("no colour schemes given");
  const viewport = o.viewports.find((v) => !/^\d+x\d+$/.test(v));
  if (viewport !== undefined) {
    throw new Error(`invalid viewport "${viewport}": expected WxH, e.g. 1280x800`);
  }
  const scheme = o.schemes.find((s) => !(SCHEMES as readonly string[]).includes(s));
  if (scheme !== undefined) {
    throw new Error(`invalid colour scheme "${scheme}": expected ${SCHEMES.join(" | ")}`);
  }
  if (!BROWSERS.includes(o.browser)) {
    throw new Error(`invalid browser "${o.browser}": expected ${BROWSERS.join(" | ")}`);
  }
  if (!FAIL_ON.includes(o.failOn)) {
    throw new Error(`invalid failOn "${o.failOn}": expected ${FAIL_ON.join(" | ")}`);
  }
}

/** Why a run couldn't happen, with the fix when the browser is missing. */
export function explain(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  return /executable doesn't exist|browserType\.launch/i.test(message)
    ? `${message}\n\nThe browser is missing. Install it with: npx playwright install chromium`
    : message;
}

// Runs in the page. A scope that matches nothing would otherwise check nothing
// and pass; a selector that does not parse would fail deep inside a check.
function selectorProblem(o: { scope: string; ignore: string[] }): string | null {
  try {
    if (!document.querySelector(o.scope)) return `scope "${o.scope}" matched nothing`;
  } catch {
    return `scope "${o.scope}" is not a valid CSS selector`;
  }
  for (const sel of o.ignore) {
    try {
      document.querySelector(sel);
    } catch {
      return `ignore "${sel}" is not a valid CSS selector`;
    }
  }
  return null;
}

// Content that fades in as it scrolls into view is invisible until then, and
// invisible elements are not checked. One pass down the page, then back to the top.
async function scrollThrough(page: Page) {
  await page.evaluate(async () => {
    const frame = () => new Promise((r) => requestAnimationFrame(r));
    // ponytail: stops after 100 screens, so an endless feed is only checked that far down.
    for (let y = 0, i = 0; y < document.documentElement.scrollHeight && i < 100; y += window.innerHeight, i++) {
      window.scrollTo({ top: y, behavior: "instant" });
      await frame();
      await frame();
    }
    window.scrollTo({ top: 0, behavior: "instant" });
    await frame();
  });
}

async function settle(page: Page, wait: string) {
  const ms = Number(wait);
  if (Number.isFinite(ms)) await page.waitForTimeout(ms);
  else await page.waitForSelector(wait, { timeout: 10_000 });
}

function summarise(report: Report, failOn: Report["summary"]["failOn"]) {
  let errors = 0;
  let warnings = 0;
  const bump = (s: "error" | "warning") => (s === "error" ? errors++ : warnings++);

  for (const f of report.tokens?.findings ?? []) bump(f.severity);

  // Count distinct problems, not problem x cell: the same overflow in six
  // cells is one thing to fix.
  const layoutSeen = new Set<string>();
  for (const c of report.layout?.cells ?? []) {
    for (const f of c.findings) {
      const k = `${f.kind}|${f.sample}|${f.message}`;
      if (!layoutSeen.has(k)) {
        layoutSeen.add(k);
        bump(f.severity);
      }
    }
  }
  const a11ySeen = new Set<string>();
  for (const c of report.a11y?.cells ?? []) {
    for (const v of c.violations) {
      if (!a11ySeen.has(v.id)) {
        a11ySeen.add(v.id);
        bump(v.severity);
      }
    }
  }

  const passed =
    failOn === "none" ? true : failOn === "warning" ? errors + warnings === 0 : errors === 0;
  return { errors, warnings, passed, failOn };
}
