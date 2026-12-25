import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import * as playwright from "playwright";
import type { Browser, Page } from "playwright";
import { checkA11y } from "./checks/a11y.js";
import { MARK, checkLayout } from "./checks/layout.js";
import { checkTokens, mergeTokens, type TokensResult } from "./checks/tokens.js";
import {
  DEFAULT_PROPS, DEFAULT_SCHEMES, DEFAULT_VIEWPORTS,
  type Report, type RunOptions, type TokenKind,
} from "./types.js";

export const VERSION = (
  createRequire(import.meta.url)("../package.json") as { version: string }
).version;

export async function run(options: RunOptions): Promise<Report> {
  return (await runAll({ ...options, urls: [] }))[0]!;
}

const withDefaults = (options: RunOptions) => ({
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
  urls: [] as string[],
  updateBaseline: false,
  betaTokenKinds: [] as TokenKind[],
  betaAnnotate: false,
  // The CLI passes every flag, so drop the unset ones or they beat the defaults.
  ...(Object.fromEntries(
    Object.entries(options).filter(([, v]) => v !== undefined),
  ) as RunOptions),
});
type Options = ReturnType<typeof withDefaults>;

/** Beta: url and then urls in one browser, one report per page. The shape of the result may change. */
export async function runAll(options: RunOptions): Promise<Report[]> {
  const o = withDefaults(options);
  o.viewports = [...new Set(o.viewports)];
  o.schemes = [...new Set(o.schemes)];
  validate(o);
  const out = resolve(o.out);
  if (o.layout) await clearScreenshots(out);
  // Read before the browser opens, so a missing file costs nothing.
  const baseline = o.baseline === undefined ? undefined : resolve(o.baseline);
  const known = baseline && !o.updateBaseline ? await readBaseline(baseline) : undefined;

  const browser = await playwright[o.browser].launch().catch((err: Error) => {
    if (!/Executable doesn't exist/.test(err.message)) throw err;
    throw new Error(
      `the ${o.browser} browser is not installed. Install it with: npx ui-assert install ${o.browser}`,
    );
  });

  // localhost:5173/page is what people type; a browser would read "localhost:" as a scheme.
  const urls = [...new Set([o.url, ...o.urls].map((u) => (/^[\w.-]+(:\d+)?([/?#].*)?$/.test(u) ? `http://${u}` : u)))];
  const reports: Report[] = [];
  try {
    for (const [i, url] of urls.entries()) {
      // Screenshot names carry no URL, so with several pages they get the page's number in front.
      reports.push(await check(browser, { ...o, url }, out, urls.length > 1 ? `${i + 1}-` : ""));
    }
  } finally {
    await browser.close();
  }

  if (baseline) await applyBaseline(reports, baseline, known);
  for (const report of reports) report.summary = summarise(report, o.failOn);
  return reports;
}

async function check(browser: Browser, o: Options, out: string, prefix: string): Promise<Report> {
  const startedAt = new Date();
  const t0 = Date.now();
  const report: Report = {
    version: VERSION,
    url: o.url,
    browser: o.browser,
    startedAt: startedAt.toISOString(),
    durationMs: 0,
    matrix: { viewports: o.viewports, schemes: o.schemes },
    summary: { errors: 0, warnings: 0, passed: true, failOn: o.failOn },
  };

  // Reduced motion from the first paint, so intro animations are not caught half way.
  const context = await browser
    .newContext({
      reducedMotion: "reduce", storageState: o.storageState, extraHTTPHeaders: o.headers,
      // The first viewport from the start, so the page loads and is scrolled through at a size that was asked for.
      viewport: size(o.viewports[0]!),
    })
    .catch((err: Error) => {
      if (!/storage state/i.test(err.message)) throw err;
      throw new Error(`could not read the storage state file ${o.storageState}`);
    });
  try {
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
      for (const scheme of o.schemes) {
        await page.setViewportSize(size(viewport));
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
            cell.screenshot = join(out, `${prefix}${viewport}-${scheme}.png`);
            if (o.betaAnnotate) {
              cell.annotated = true;
              await page.evaluate((mark) => {
                const style = document.createElement("style");
                style.id = mark;
                style.textContent = `[${mark}] { outline: 3px solid #f0f !important; outline-offset: 2px !important; }`;
                document.head.append(style);
                document.querySelector(`[${mark}]`)?.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
              }, MARK);
            }
            await page.screenshot({ fullPage: false, path: cell.screenshot });
            // Put the page back as it was, or the marks would be in the next check's results.
            if (o.betaAnnotate) {
              await page.evaluate((mark) => {
                document.getElementById(mark)?.remove();
                document.querySelectorAll(`[${mark}]`).forEach((el) => el.removeAttribute(mark));
                window.scrollTo({ top: 0, left: 0, behavior: "instant" });
              }, MARK);
            }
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
    await context.close();
  }

  report.durationMs = Date.now() - t0;
  return report;
}

// Beta. One key per finding, made of things that stay the same between runs:
// the page's path (not its origin, which differs between a laptop and CI), and
// no pixel numbers. An axe rule has one key per element it failed on, so a new
// element under a known rule is not hidden.
function* keyed(report: Report): Generator<[{ known?: true }, string[]]> {
  const at = URL.parse(report.url);
  const page = at ? at.pathname + at.search : report.url;
  for (const f of report.tokens?.findings ?? []) {
    yield [f, [`${page}|tokens|${f.kind}|${f.property}|${f.value}|${f.selector}`]];
  }
  for (const c of report.layout?.cells ?? []) {
    // The viewport is in the key, so a known finding that spreads to another size is new.
    // One key per element with the same path, so one more element failing there is new too.
    for (const f of c.findings) {
      const k = `${page}|layout|${c.viewport}|${f.kind}|${f.sample}`;
      yield [f, Array.from({ length: f.elements ?? 1 }, (_, i) => (i ? `${k}|${i + 1}` : k))];
    }
  }
  for (const c of report.a11y?.cells ?? []) {
    for (const v of c.violations) yield [v, v.targets.map((t) => `${page}|a11y|${v.id}|${t}`)];
  }
}

async function readBaseline(file: string): Promise<Set<string>> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch {
    throw new Error(`could not read the baseline file ${file}; write it with --update-baseline`);
  }
  try {
    const { keys } = JSON.parse(text) as { keys: string[] };
    if (!Array.isArray(keys) || keys.some((k) => typeof k !== "string")) throw new Error("no keys");
    return new Set(keys);
  } catch {
    throw new Error(`the baseline file ${file} is not one this version wrote; write it again with --update-baseline`);
  }
}

// Without a set of known keys this run writes the file, and everything it found is known.
async function applyBaseline(reports: Report[], file: string, known?: Set<string>) {
  const found = reports.flatMap((r) => [...keyed(r)]);
  if (!known) {
    known = new Set(found.flatMap(([, keys]) => keys));
    await writeFile(file, `${JSON.stringify({ keys: [...known].sort() }, null, 2)}\n`).catch(() => {
      throw new Error(`could not write the baseline file ${file}`);
    });
    for (const report of reports) report.baseline = { file, updated: true };
  } else {
    for (const report of reports) report.baseline = { file };
  }
  for (const [finding, keys] of found) {
    if (keys.length && keys.every((k) => known.has(k))) finding.known = true;
  }
}

const size = (viewport: string) => {
  const [w, h] = viewport.split("x").map(Number);
  return { width: w ?? 1280, height: h ?? 800 };
};

const SCHEMES = ["light", "dark", "no-preference"] as const;
export const BROWSERS = ["chromium", "firefox", "webkit"];
const WAIT_UNTIL = ["load", "domcontentloaded", "networkidle"];
const SHOT = /^(\d+-)?\d+x\d+-(light|dark|no-preference)\.png$/;

// Screenshots from an earlier run would read as this run's. Only files this
// tool names are removed, so pointing --out at a folder with other images is safe.
async function clearScreenshots(dir: string) {
  const names = await readdir(dir).catch(() => [] as string[]);
  await Promise.all(names.filter((n) => SHOT.test(n)).map((n) => rm(join(dir, n), { force: true })));
}
const FAIL_ON = ["error", "warning", "none"];
const TOKEN_KINDS = ["space", "radius", "type"];

// Options arrive untyped from flags, config files and MCP calls; reject bad ones
// before launching a browser rather than failing deep inside Playwright.
function validate(o: {
  viewports: string[]; schemes: string[]; browser: string; failOn: string;
  tokens: boolean; layout: boolean; a11y: boolean;
  wait: string | number; waitUntil: string; timeout?: number;
  baseline?: string; updateBaseline: boolean; betaTokenKinds: string[];
}) {
  if (o.updateBaseline && !o.baseline) throw new Error("updateBaseline needs a baseline file to write");
  const kind = o.betaTokenKinds.find((k) => !TOKEN_KINDS.includes(k));
  if (kind !== undefined) {
    throw new Error(`invalid token kind "${kind}": expected ${TOKEN_KINDS.join(" | ")}`);
  }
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
// invisible elements are not checked. One pass down the page and down each
// container that scrolls inside it, then back to the top.
async function scrollThrough(page: Page) {
  await page.evaluate(async () => {
    const frame = () => new Promise((r) => requestAnimationFrame(r));
    // ponytail: stops after 100 screens, so an endless feed is only checked that far down.
    const through = async (el: Element) => {
      for (let y = 0, i = 0; y < el.scrollHeight && i < 100; y += el.clientHeight || 1, i++) {
        el.scrollTo({ top: y, behavior: "instant" });
        await frame();
        await frame();
      }
      el.scrollTo({ top: 0, behavior: "instant" });
    };
    const root = document.scrollingElement ?? document.documentElement;
    await through(root);
    // ponytail: the first 20 scrolling containers; content that hides again when scrolled away stays unchecked.
    const inner = Array.from(document.querySelectorAll("body *")).filter(
      (el) => /auto|scroll/.test(getComputedStyle(el).overflowY) && el.scrollHeight > el.clientHeight + 1,
    );
    for (const el of inner.slice(0, 20)) await through(el);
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

  // Count distinct problems, not problem x cell: the same overflow in six
  // cells is one thing to fix. A problem is known (beta, from the baseline file)
  // only when it is known in every cell it shows up in.
  const seen = new Map<string, { severity: "error" | "warning"; known: boolean }>();
  const note = (k: string, f: { severity: "error" | "warning"; known?: true }) => {
    const entry = seen.get(k) ?? { severity: f.severity, known: true };
    // The worst one counts: clipped at one viewport and overflowing at another is an error.
    if (f.severity === "error") entry.severity = "error";
    entry.known &&= !!f.known;
    seen.set(k, entry);
  };
  for (const [i, f] of (report.tokens?.findings ?? []).entries()) note(`tokens|${i}`, f);
  for (const c of report.layout?.cells ?? []) {
    for (const f of c.findings) note(`layout|${f.kind}|${f.sample}`, f);
  }
  for (const c of report.a11y?.cells ?? []) {
    for (const v of c.violations) note(`a11y|${v.id}`, v);
  }
  let known = 0;
  for (const entry of seen.values()) entry.known ? known++ : bump(entry.severity);

  const passed =
    failOn === "none" ? true : failOn === "warning" ? errors + warnings === 0 : errors === 0;
  return { errors, warnings, passed, failOn, ...(report.baseline ? { known } : {}) };
}
