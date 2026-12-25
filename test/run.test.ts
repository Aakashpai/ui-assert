import { existsSync, rmSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { formatText } from "../src/report.js";
import { run } from "../src/run.js";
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

describe("formatText", () => {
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
