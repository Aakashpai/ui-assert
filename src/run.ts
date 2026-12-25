import { mkdir, readdir, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import * as playwright from "playwright";
import type { Page } from "playwright";
import { checkA11y } from "./checks/a11y.js";
import { checkLayout } from "./checks/layout.js";
import { checkTokens, mergeTokens, type TokensResult } from "./checks/tokens.js";
import {
  DEFAULT_PROPS, DEFAULT_SCHEMES, DEFAULT_VIEWPORTS,
  type Report, type RunOptions,
} from "./types.js";

export const VERSION = (
  createRequire(import.meta.url)("../package.json") as { version: string }
).version;

export async function run(options: RunOptions): Promise<Report> {
  const o = {
    scope: "body",
    viewports: DEFAULT_VIEWPORTS,
    schemes: DEFAULT_SCHEMES,
    browser: "chromium" as const,
    wait: "250" as string | number,
    waitUntil: "networkidle" as const,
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

  o.viewports = [...new Set(o.viewports)];
  o.schemes = [...new Set(o.schemes)];
  validate(o);
  const out = resolve(o.out);
  if (o.layout) await clearScreenshots(out);

  const startedAt = new Date();
  const t0 = Date.now();
  const browser = await playwright[o.browser].launch().catch((err: Error) => {
    if (!/Executable doesn't exist/.test(err.message)) throw err;
    throw new Error(
      `the ${o.browser} browser is not installed. Install it with: npx ui-assert install ${o.browser}`,
    );
  });

  const report: Report = {
    version: VERSION,
    url: o.url,
    browser: o.browser,
    startedAt: startedAt.toISOString(),
    durationMs: 0,
    matrix: { viewports: o.viewports, schemes: o.schemes },
    summary: { errors: 0, warnings: 0, passed: true, failOn: o.failOn },
  };

  try {
    // Reduced motion from the first paint, so intro animations are not caught half way.
    const context = await browser
      .newContext({ reducedMotion: "reduce", storageState: o.storageState, extraHTTPHeaders: o.headers })
      .catch((err: Error) => {
        if (!/storage state/i.test(err.message)) throw err;
        throw new Error(`could not read the storage state file ${o.storageState}`);
      });
    const page = await context.newPage();

    const res = await page
      .goto(o.url, {
        waitUntil: o.waitUntil === "domcontentloaded" ? "domcontentloaded" : "load",
        timeout: o.timeout ?? 30_000,
      })
      .catch((err: Error) => {
        const reason = firstLine(err);
        if (/CONNECTION_REFUSED|Could not connect/i.test(reason)) {
          throw new Error(`could not reach ${o.url}: nothing is listening there. Is the dev server running?`);
        }
        if (err.name === "TimeoutError") {
          throw new Error(`${o.url} did not finish loading within ${o.timeout ?? 30_000} ms`);
        }
        if (/invalid url/i.test(reason)) {
          throw new Error(`"${o.url}" is not a URL a browser can open; start it with http:// or https://`);
        }
        throw new Error(`could not load ${o.url}: ${reason}`);
      });
    // goto resolves on 4xx/5xx too; a verdict on an error page would be meaningless.
    if (res && !res.ok()) {
      throw new Error(`${o.url} responded ${res.status()} ${res.statusText()}`.trim());
    }
    // HMR websockets and polling keep a dev server's network busy forever, so
    // networkidle may never come; the loaded page is good enough to carry on with.
    if (o.waitUntil === "networkidle") {
      await page.waitForLoadState("networkidle", { timeout: o.timeout ?? 10_000 }).catch(() => {});
    }
    await settle(page, o.wait, o.timeout ?? 10_000);

    // A redirect to a login page would otherwise pass under the URL that was asked for.
    if (page.url() !== o.url && page.url() !== URL.parse(o.url)?.href) report.finalUrl = page.url();
    report.title = await page.title();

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
        await settle(page, o.wait, o.timeout ?? 10_000);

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
              await mkdir(out, { recursive: true });
              outMade = true;
            }
            cell.screenshot = join(out, `${viewport}-${scheme}.png`);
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
export const BROWSERS = ["chromium", "firefox", "webkit"];
const WAIT_UNTIL = ["load", "domcontentloaded", "networkidle"];
const SHOT = /^\d+x\d+-(light|dark|no-preference)\.png$/;

// Screenshots from an earlier run would read as this run's. Only files this
// tool names are removed, so pointing --out at a folder with other images is safe.
async function clearScreenshots(dir: string) {
  const names = await readdir(dir).catch(() => [] as string[]);
  await Promise.all(names.filter((n) => SHOT.test(n)).map((n) => rm(join(dir, n), { force: true })));
}
const FAIL_ON = ["error", "warning", "none"];

// Options arrive untyped from flags, config files and MCP calls; reject bad ones
// before launching a browser rather than failing deep inside Playwright.
function validate(o: {
  viewports: string[]; schemes: string[]; browser: string; failOn: string;
  tokens: boolean; layout: boolean; a11y: boolean;
  wait: string | number; waitUntil: string; timeout?: number;
}) {
  if (!o.tokens && !o.layout && !o.a11y) throw new Error("every check is turned off, nothing to run");
  if (!o.viewports.length) throw new Error("no viewports given");
  if (!o.schemes.length) throw new Error("no colour schemes given");
  const viewport = o.viewports.find((v) => !/^[1-9]\d*x[1-9]\d*$/.test(v));
  if (viewport !== undefined) {
    throw new Error(`invalid viewport "${viewport}": expected WxH, e.g. 1280x800`);
  }
  if (!WAIT_UNTIL.includes(o.waitUntil)) {
    throw new Error(`invalid waitUntil "${o.waitUntil}": expected ${WAIT_UNTIL.join(" | ")}`);
  }
  if (o.timeout !== undefined && !(o.timeout > 0)) {
    throw new Error(`invalid timeout "${o.timeout}": expected a number of ms above 0`);
  }
  // The wait is repeated in every cell, so a large number is almost always a mistake.
  if (Number(o.wait) < 0 || Number(o.wait) > MAX_WAIT) {
    throw new Error(`invalid wait "${o.wait}": expected a selector or 0 to ${MAX_WAIT} ms`);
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

const MAX_WAIT = 60_000;

// Playwright messages carry a call log and colour codes after the first line.
const firstLine = (err: unknown) =>
  (err instanceof Error ? err.message : String(err))
    .replace(/\x1b\[[0-9;]*m/g, "")
    .split("\n")[0]!
    .replace(/^(page|frame|browserType|browser|browserContext|locator)\.\w+: /, "")
    .trim();

/** Why a run couldn't happen, as one plain line. */
export const explain = (err: unknown): string => firstLine(err);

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

async function settle(page: Page, wait: string | number, timeout: number) {
  const ms = Number(wait);
  if (Number.isFinite(ms)) return void (await page.waitForTimeout(ms));
  await page.waitForSelector(String(wait), { timeout }).catch((err: Error) => {
    throw new Error(
      err.name === "TimeoutError"
        ? `wait selector "${wait}" did not appear within ${timeout} ms`
        : `wait "${wait}" is not a selector the browser understands`,
    );
  });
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
