import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { formatAll, formatText } from "../src/report.js";
import { run, runAll } from "../src/run.js";
import type { Report } from "../src/types.js";
import { startServer } from "./server.js";

const OUT = "ui-assert-out-test";
let origin: string;
let close: () => Promise<void>;
let bad: Report;

beforeAll(async () => {
  ({ origin, close } = await startServer());
  rmSync(OUT, { recursive: true, force: true });
  bad = await run({ url: `${origin}/bad.html`, out: OUT, viewports: ["375x812"] });
});

afterAll(async () => {
  rmSync(OUT, { recursive: true, force: true });
  await close();
});

const tokenKinds = (r: Report, kind: string) =>
  (r.tokens?.findings ?? []).filter((f) => f.kind === kind);
const layoutMessages = (r: Report) =>
  (r.layout?.cells ?? []).flatMap((c) => c.findings.map((f) => f.message));
const a11yIds = (r: Report) =>
  (r.a11y?.cells ?? []).flatMap((c) => c.violations.map((v) => v.id));

describe("bad fixture", () => {
  it("reports the undefined token with no fallback as an error", () => {
    const f = tokenKinds(bad, "undefined-token").find((x) => x.token === "--surface-missing");
    expect(f).toBeDefined();
    expect(f!.severity).toBe("error");
    expect(f!.property).toBe("background-color");
  });

  it("reports the undefined token with a fallback as a warning", () => {
    const f = tokenKinds(bad, "fallback-used").find((x) => x.token === "--gap-missing");
    expect(f).toBeDefined();
    expect(f!.severity).toBe("warning");
  });

  it("reports hardcoded colours from stylesheets and inline styles", () => {
    const values = tokenKinds(bad, "hardcoded").map((f) => f.value);
    expect(values).toContain("rgb(255, 0, 0)");
    expect(values).toContain("rgb(1, 2, 3)");
  });

  it("reports layout overflow, offscreen elements and small targets", () => {
    const messages = layoutMessages(bad);
    expect(messages.some((m) => m.startsWith("text overflows box"))).toBe(true);
    expect(messages.some((m) => m.startsWith("extends past viewport"))).toBe(true);
    expect(messages.some((m) => m.includes("smaller than 24x24"))).toBe(true);
    expect(messages.some((m) => m.startsWith("horizontal page overflow"))).toBe(true);
  });

  it("reports axe violations", () => {
    expect(a11yIds(bad)).toContain("image-alt");
    expect(a11yIds(bad)).toContain("color-contrast");
  });

  it("screenshots the failing cells", () => {
    const shot = bad.layout!.cells.find((c) => c.screenshot)?.screenshot;
    expect(shot).toBeDefined();
    expect(existsSync(shot!)).toBe(true);
  });

  it("fails", () => {
    expect(bad.summary.passed).toBe(false);
    expect(bad.summary.errors).toBeGreaterThan(0);
  });
});

describe("tokens check", () => {
  const find = (token: string) => bad.tokens!.findings.filter((f) => f.token === token);

  it("reads a var() written in a shorthand, in a stylesheet and inline", () => {
    expect(find("--short-bg-missing")).toMatchObject([{ kind: "undefined-token", property: "background" }]);
    expect(find("--short-border-missing")).toMatchObject([{ kind: "undefined-token", property: "border-top" }]);
    expect(find("--inline-missing")).toMatchObject([{ kind: "undefined-token", property: "background" }]);
  });

  it("reports one border declaration once, not once per side", () => {
    const green = tokenKinds(bad, "hardcoded").filter((f) => f.value === "rgb(0, 255, 0)");
    expect(green.map((f) => f.property)).toEqual(["border-color"]);
  });

  it("accepts a variable set by the same ::before or :hover rule that uses it", () => {
    expect(find("--own-pc")).toEqual([]);
    expect(find("--own-hc")).toEqual([]);
  });

  it("checks a rule whose state sits inside :not()", () => {
    expect(tokenKinds(bad, "hardcoded").map((f) => f.selector)).toContain(".nh:not(:hover)");
  });

  it("counts a rule whose selector it cannot match, and says so", () => {
    expect(bad.tokens!.unmatchedRules).toBe(1);
    expect(formatText(bad)).toContain("1 rule not checked (selector not understood)");
  });

  it("checks a :focus-visible rule against the elements it can apply to", () => {
    expect(tokenKinds(bad, "hardcoded").map((f) => f.selector)).toContain(".nh:focus-visible");
  });

  it("checks rules on html and body", () => {
    const f = tokenKinds(bad, "hardcoded").find((x) => x.selector === "html");
    expect(f).toMatchObject({ property: "caret-color", sample: "html" });
  });

  it("does not take url(#fade) for a hex colour", () => {
    expect(bad.tokens!.findings.filter((f) => f.property === "fill")).toEqual([]);
  });
});

describe("layout check", () => {
  const samples = (r: Report, kind: string) => [
    ...new Set(r.layout!.cells.flatMap((c) => c.findings.filter((f) => f.kind === kind).map((f) => f.sample))),
  ];

  it("checks content that only appears once scrolled into view", () => {
    expect(samples(bad, "target-size").some((s) => s.includes("late-btn"))).toBe(true);
  });

  it("reports the outermost off-screen element only", () => {
    expect(samples(bad, "offscreen")).toEqual(["body > main > div.offscreen"]);
  });

  it("says how many elements each cell covered", () => {
    expect(bad.layout!.cells[0]!.elements).toBeGreaterThan(10);
    expect(formatText(bad)).toMatch(/layout .*\(\d+ elements checked\)/);
  });

  describe("edge fixture", () => {
    let edge: Report;
    beforeAll(async () => {
      edge = await run({
        url: `${origin}/edge.html`, out: OUT, viewports: ["375x812"], schemes: ["light"],
        tokens: false, a11y: false,
      });
    });

    it("warns, not fails, on overflow hidden by overflow-x on the page", () => {
      const f = edge.layout!.cells[0]!.findings.filter((x) => x.kind === "offscreen");
      expect(f).toMatchObject([{ severity: "warning", sample: "body > main > div.blob" }]);
      expect(f[0]!.message).toContain("hidden by page overflow-x");
      expect(edge.summary.passed).toBe(true);
    });

    it("says when findings and elements were cut off", () => {
      const cell = edge.layout!.cells[0]!;
      expect(cell.findings.filter((f) => f.kind === "target-size")).toHaveLength(25);
      expect(cell.truncated).toEqual(["target-size"]);
      expect(cell.unscanned).toBeGreaterThan(0);
      const text = formatText(edge);
      expect(text).toContain("more target-size findings truncated at 25");
      expect(text).toContain("only the first 5000 elements were checked");
    });
  });
});

describe("good fixture", () => {
  // good.html also holds a skip link, .sr-only text, a visually hidden checkbox,
  // a button inside a sentence, a native checkbox and a reduced-motion-only
  // animation state; none of them is a finding.
  it("notes contrast that axe could not measure without failing", async () => {
    const r = await run({
      url: `${origin}/good.html`, out: OUT, viewports: ["375x812"], schemes: ["light"],
      tokens: false, layout: false,
    });
    expect(r.a11y!.cells[0]!.contrastUnchecked).toBeGreaterThan(0);
    expect(r.summary.passed).toBe(true);
    expect(formatText(r)).toMatch(/a11y      ok   \(contrast not measured on \d+ elements?\)/);
  });

  it("passes with no findings", async () => {
    const r = await run({ url: `${origin}/good.html`, out: OUT, viewports: ["375x812"] });
    expect(r.tokens!.findings).toEqual([]);
    expect(r.layout!.cells.flatMap((c) => c.findings)).toEqual([]);
    expect(r.a11y!.cells.flatMap((c) => c.violations)).toEqual([]);
    expect(r.summary).toMatchObject({ errors: 0, warnings: 0, passed: true });
  });
});

describe("scope", () => {
  const opts = { out: OUT, viewports: ["375x812"], schemes: ["light"] };

  it("refuses a scope that matches nothing", async () => {
    await expect(run({ url: `${origin}/good.html`, scope: ".nope", ...opts })).rejects.toThrow(
      'scope ".nope" matched nothing',
    );
  });

  it("refuses a scope or ignore selector that is not valid CSS", async () => {
    await expect(run({ url: `${origin}/good.html`, scope: "[[", ...opts })).rejects.toThrow(
      'scope "[[" is not a valid CSS selector',
    );
    await expect(run({ url: `${origin}/good.html`, ignore: ["[["], ...opts })).rejects.toThrow(
      'ignore "[[" is not a valid CSS selector',
    );
  });

  it("restricts findings to the subtree", async () => {
    const r = await run({
      url: `${origin}/bad.html`,
      scope: "h1.title",
      out: OUT,
      viewports: ["375x812"],
      schemes: ["light"],
      a11y: false,
    });
    expect(r.tokens!.findings).toEqual([]);
  });
});

describe("what was loaded", () => {
  const one = { viewports: ["375x812"], schemes: ["light"], out: OUT };

  it("names the final URL and title after a redirect", async () => {
    const r = await run({ url: `${origin}/redir`, ...one });
    expect(r.url).toBe(`${origin}/redir`);
    expect(r.finalUrl).toBe(`${origin}/good.html`);
    expect(r.title).toBe("good fixture");
    expect(formatText(r)).toContain(`  redirected to ${origin}/good.html  "good fixture"`);
  });

  it("has no final URL when the page did not move", async () => {
    const r = await run({ url: `${origin}/good.html`, ...one });
    expect(r.finalUrl).toBeUndefined();
    expect(formatText(r)).not.toContain("redirected");
  });

  it("carries the package version", () => {
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    expect(bad.version).toBe(pkg.version);
  });

  it("gets past a login with a header or a storage state file", async () => {
    await expect(run({ url: `${origin}/auth`, ...one })).rejects.toThrow(/\/auth responded 401/);

    const byHeader = await run({ url: `${origin}/auth`, ...one, headers: { "x-test-auth": "yes" } });
    expect(byHeader.summary.passed).toBe(true);

    const dir = mkdtempSync(join(tmpdir(), "ui-assert-"));
    const state = join(dir, "state.json");
    const cookie = {
      name: "session", value: "ok", domain: "127.0.0.1", path: "/",
      expires: -1, httpOnly: false, secure: false, sameSite: "Lax",
    };
    writeFileSync(state, JSON.stringify({ cookies: [cookie], origins: [] }));
    const byCookie = await run({ url: `${origin}/auth`, ...one, storageState: state });
    rmSync(dir, { recursive: true, force: true });
    expect(byCookie.summary.passed).toBe(true);
  });

  it("checks a page whose network never goes quiet instead of failing", async () => {
    const r = await run({ url: `${origin}/poll.html`, ...one, timeout: 500 });
    expect(r.title).toBe("Polling page");
    expect(r.summary.passed).toBe(true);
  });

  it("says in one plain line why a page could not be loaded", async () => {
    const gone = await startServer();
    await gone.close();
    await expect(run({ url: `${gone.origin}/good.html`, ...one })).rejects.toThrow(
      `could not reach ${gone.origin}/good.html: nothing is listening there. Is the dev server running?`,
    );
    await expect(run({ url: `${origin}/good.html`, ...one, wait: ".never", timeout: 300 })).rejects.toThrow(
      'wait selector ".never" did not appear within 300 ms',
    );
    await expect(run({ url: `${origin}/good.html`, ...one, storageState: "/nope/state.json" })).rejects.toThrow(
      "could not read the storage state file /nope/state.json",
    );
    await expect(run({ url: "::::", ...one })).rejects.toThrow(
      '"::::" is not a URL a browser can open; start it with http:// or https://',
    );
  });
});

describe("option checks", () => {
  const url = () => `${origin}/good.html`;

  it("refuses a run with every check turned off", async () => {
    await expect(run({ url: url(), tokens: false, layout: false, a11y: false })).rejects.toThrow(
      "every check is turned off",
    );
  });

  it("refuses a viewport with a zero side, a huge wait and a bad timeout", async () => {
    await expect(run({ url: url(), viewports: ["0x0"] })).rejects.toThrow('invalid viewport "0x0"');
    await expect(run({ url: url(), wait: "1e9" })).rejects.toThrow('invalid wait "1e9"');
    await expect(run({ url: url(), timeout: 0 })).rejects.toThrow('invalid timeout "0"');
    await expect(run({ url: url(), waitUntil: "idle" as never })).rejects.toThrow('invalid waitUntil "idle"');
  });

  it("runs a repeated viewport or scheme once", async () => {
    const r = await run({
      url: url(), out: OUT, viewports: ["375x812", "375x812"], schemes: ["light", "light"], wait: 0,
    });
    expect(r.matrix).toEqual({ viewports: ["375x812"], schemes: ["light"] });
    expect(r.layout!.cells).toHaveLength(1);
  });
});

describe("screenshots", () => {
  it("gives an absolute path and lists the files once in the text report", () => {
    const shot = bad.layout!.cells.find((c) => c.screenshot)!.screenshot!;
    expect(isAbsolute(shot)).toBe(true);
    const lines = formatText(bad).split("\n").filter((l) => l.includes(".png"));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^  screenshots in \/.*ui-assert-out-test: 375x812-light\.png, 375x812-dark\.png$/);
  });

  it("removes the last run's screenshots and nothing else", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ui-assert-"));
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "375x812-dark.png"), "old");
    writeFileSync(join(dir, "logo.png"), "mine");
    await run({ url: `${origin}/good.html`, out: dir, viewports: ["375x812"], schemes: ["light"] });
    const left = { stale: existsSync(join(dir, "375x812-dark.png")), other: existsSync(join(dir, "logo.png")) };
    rmSync(dir, { recursive: true, force: true });
    expect(left).toEqual({ stale: false, other: true });
  });
});

describe("beta: baseline", () => {
  const one = { viewports: ["375x812"], schemes: ["light"], out: OUT };
  let dir: string;
  let file: string;
  let written: Report;
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "ui-assert-"));
    file = join(dir, "baseline.json");
    written = await run({ url: `${origin}/bad.html`, ...one, baseline: file, updateBaseline: true });
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("writes the findings as keys with no origin and no pixel numbers", () => {
    const { keys } = JSON.parse(readFileSync(file, "utf8")) as { keys: string[] };
    expect(keys).toContain("/bad.html|layout|text-overflow|body > main > div.nowrap");
    expect(keys).toContain("/bad.html|a11y|image-alt|img");
    expect(keys.filter((k) => k.includes(origin) || /\|layout\|.*\d+px/.test(k))).toEqual([]);
    expect(written.summary).toMatchObject({ errors: 0, warnings: 0, passed: true });
    expect(written.summary.known).toBeGreaterThan(5);
    expect(formatText(written)).toContain(`baseline  written with ${written.summary.known} findings, all left out   (beta, ${file})`);
  });

  it("passes when every finding is in the file, and says how many were left out", async () => {
    const r = await run({ url: `${origin}/bad.html`, ...one, baseline: file });
    expect(r.summary).toEqual({ errors: 0, warnings: 0, passed: true, failOn: "error", known: written.summary.known });
    const text = formatText(r);
    expect(text).toContain(`baseline  ${r.summary.known} known findings left out   (beta, ${file})`);
    expect(text).not.toContain("undefined token");
    expect(text).toContain("a11y      ok");
  });

  it("fails on a finding the file does not list, and shows only that one", async () => {
    const { keys } = JSON.parse(readFileSync(file, "utf8")) as { keys: string[] };
    const partial = join(dir, "partial.json");
    writeFileSync(partial, JSON.stringify({ keys: keys.filter((k) => !k.includes("|image-alt|")) }));
    const r = await run({ url: `${origin}/bad.html`, ...one, baseline: partial });
    expect(r.summary).toMatchObject({ errors: 1, warnings: 0, passed: false, known: written.summary.known! - 1 });
    const text = formatText(r);
    expect(text).toContain("image-alt");
    expect(text).not.toContain("color-contrast");
    expect(text.split("\n").at(-1)).toBe("FAIL  1 error, 0 warnings");
  });

  it("refuses a missing or foreign file, and an update with no file", async () => {
    await expect(run({ url: `${origin}/bad.html`, ...one, baseline: join(dir, "nope.json") })).rejects.toThrow(
      `could not read the baseline file ${join(dir, "nope.json")}; write it with --update-baseline`,
    );
    writeFileSync(join(dir, "other.json"), "[1]");
    await expect(run({ url: `${origin}/bad.html`, ...one, baseline: join(dir, "other.json") })).rejects.toThrow(
      "is not one this version wrote",
    );
    await expect(run({ url: `${origin}/bad.html`, ...one, updateBaseline: true })).rejects.toThrow(
      "updateBaseline needs a baseline file to write",
    );
  });

  it("leaves a report without a baseline as it was", () => {
    expect(bad.baseline).toBeUndefined();
    expect(bad.summary.known).toBeUndefined();
    expect(formatText(bad)).not.toContain("baseline");
  });
});

describe("beta: several URLs", () => {
  let reports: Report[];
  let dir: string;
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "ui-assert-"));
    reports = await runAll({
      url: `${origin}/good.html`, urls: [`${origin}/bad.html`, `${origin}/good.html`],
      viewports: ["375x812"], schemes: ["light"], out: dir,
    });
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("gives one report per page, each page once", () => {
    expect(reports.map((r) => [r.url, r.summary.passed])).toEqual([
      [`${origin}/good.html`, true],
      [`${origin}/bad.html`, false],
    ]);
  });

  it("numbers the screenshots by page so they cannot collide", () => {
    expect(reports[1]!.layout!.cells[0]!.screenshot).toBe(join(dir, "2-375x812-light.png"));
    expect(existsSync(join(dir, "2-375x812-light.png"))).toBe(true);
  });

  it("prints a block per page and one labelled verdict", () => {
    const text = formatAll(reports);
    expect(text.match(/^ui-assert http/gm)).toHaveLength(2);
    expect(text.split("\n").at(-1)).toBe("FAIL  1 of 2 pages failed  (beta: several URLs in one run)");
    expect(formatAll([reports[0]!, reports[0]!]).split("\n").at(-1)).toBe("PASS  2 pages  (beta: several URLs in one run)");
    expect(formatAll([reports[1]!])).toBe(formatText(reports[1]!));
  });

  it("is ignored by run(), which checks one page", async () => {
    const r = await run({
      url: `${origin}/good.html`, urls: [`${origin}/bad.html`], viewports: ["375x812"], schemes: ["light"], out: dir,
    });
    expect(r.url).toBe(`${origin}/good.html`);
    expect(r.summary.passed).toBe(true);
  });
});

describe("beta: sizes written as numbers", () => {
  const one = { viewports: ["375x812"], schemes: ["light"], out: OUT, layout: false, a11y: false };
  const sized = (r: Report) =>
    r.tokens!.findings.filter((f) => f.kind === "hardcoded-size" && f.selector === ".sized");

  it("reports nothing of the kind unless asked", () => {
    expect(tokenKinds(bad, "hardcoded-size")).toEqual([]);
  });

  it("reports a shorthand once, skips 0, 1px and var(), and only warns", async () => {
    const r = await run({
      url: `${origin}/bad.html`, ...one, betaTokenKinds: ["space", "radius", "type"], strictTokens: true,
    });
    expect(sized(r).map((f) => [f.property, f.value, f.severity]).sort()).toEqual([
      ["border-radius", "7px", "warning"],
      ["font-size", "15px", "warning"],
      ["margin-top", "9px", "warning"],
      ["padding", "13px", "warning"],
    ]);
    expect(formatText(r)).toContain("hardcoded size 13px (beta)");
  });

  it("reports only the kinds asked for", async () => {
    const r = await run({ url: `${origin}/bad.html`, ...one, betaTokenKinds: ["radius"] });
    expect(sized(r).map((f) => f.property)).toEqual(["border-radius"]);
  });

  it("refuses a kind it does not know", async () => {
    await expect(
      run({ url: `${origin}/bad.html`, ...one, betaTokenKinds: ["colour" as never] }),
    ).rejects.toThrow('invalid token kind "colour": expected space | radius | type');
  });
});

describe("beta: outlined screenshots", () => {
  it("marks the screenshot, changes the picture and leaves the findings alone", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ui-assert-"));
    // Its own unmarked run: the shared one's screenshots are cleared by every later run into OUT.
    const fresh = await run({ url: `${origin}/bad.html`, out: join(dir, "plain"), viewports: ["375x812"] });
    const r = await run({ url: `${origin}/bad.html`, out: join(dir, "marked"), viewports: ["375x812"], betaAnnotate: true });
    const plain = fresh.layout!.cells.map((c) => readFileSync(c.screenshot!));
    const marked = r.layout!.cells.map((c) => readFileSync(c.screenshot!));    rmSync(dir, { recursive: true, force: true });

    expect(r.layout!.cells.map((c) => c.annotated)).toEqual([true, true]);
    expect(marked[0]!.equals(plain[0]!)).toBe(false);
    expect(marked[1]!.equals(plain[1]!)).toBe(false);
    // The marks are gone before the next check and the next cell: same findings as an unmarked run.
    expect(r.tokens!.findings).toEqual(bad.tokens!.findings);
    expect(r.a11y).toEqual(bad.a11y);
    expect(r.layout!.cells.map((c) => c.findings)).toEqual(bad.layout!.cells.map((c) => c.findings));
    expect(formatText(r)).toMatch(/375x812-dark\.png  \(beta: failing elements outlined\)$/m);
    expect(bad.layout!.cells[0]!.annotated).toBeUndefined();
    expect(formatText(bad)).not.toContain("outlined");
  });
});

describe("formatText", () => {
  it("prints the counts and the rule when a run passes with findings", () => {
    const { errors, warnings } = bad.summary;
    const text = formatText({ ...bad, summary: { errors, warnings, passed: true, failOn: "none" } });
    expect(text.split("\n").at(-1)).toBe(`PASS  ${errors} errors, ${warnings} warnings  (fail-on none)`);
  });

  it("names viewports, not every viewport and scheme pair", () => {
    const finding = { kind: "clipped" as const, severity: "warning" as const, message: "m", sample: "p" };
    const cell = (viewport: string, scheme: string, hit: boolean) => ({
      viewport, scheme, findings: hit ? [finding] : [], elements: 1, truncated: [], unscanned: 0,
    });
    const text = formatText({
      ...bad,
      tokens: undefined,
      a11y: undefined,
      layout: {
        cells: [
          cell("375x812", "light", true), cell("375x812", "dark", true),
          cell("768x1024", "light", false), cell("768x1024", "dark", true),
        ],
      },
    });
    expect(text).toContain("[375x812, 768x1024 dark]");
  });

  it("says all viewports when one scheme fails at every size", () => {
    const finding = { kind: "clipped" as const, severity: "warning" as const, message: "m", sample: "p" };
    const cell = (viewport: string, scheme: string) => ({
      viewport, scheme, findings: scheme === "dark" ? [finding] : [], elements: 1, truncated: [], unscanned: 0,
    });
    const text = formatText({
      ...bad,
      tokens: undefined,
      a11y: undefined,
      layout: {
        cells: ["375x812", "768x1024", "1280x800"].flatMap((v) => [cell(v, "light"), cell(v, "dark")]),
      },
    });
    expect(text).toContain("[all viewports dark]");
  });

  it("keeps the short wording and plain help links", () => {
    const text = formatText(bad);
    expect(text).toContain("fallback used for --gap-missing");
    expect(text).toContain("https://dequeuniversity.com/rules/axe/");
    expect(text).not.toContain("?application=");
  });


  it("prints one line per finding with no ANSI codes", () => {
    const text = formatText(bad);
    expect(text).not.toMatch(new RegExp(String.fromCharCode(27) + "\\["));
    expect(text).toContain("FAIL");
    expect(text).toContain("undefined token --surface-missing");

    const findingLines = text
      .split("\n")
      .filter((l) => l.startsWith("  error") || l.startsWith("  warning"));
    expect(findingLines.length).toBe(bad.tokens!.findings.length);
  });

  it("prints ok for a clean section and PASS overall", () => {
    const clean: Report = {
      ...bad,
      tokens: { findings: [], skippedSheets: 0, inspectedRules: 3, unmatchedRules: 0, truncated: [] },
      layout: { cells: [] },
      a11y: { cells: [] },
      summary: { errors: 0, warnings: 0, passed: true, failOn: "error" },
    };
    const text = formatText(clean);
    expect(text).toContain("layout    ok");
    expect(text).toContain("a11y      ok");
    expect(text.trim().endsWith("PASS")).toBe(true);
  });
});
