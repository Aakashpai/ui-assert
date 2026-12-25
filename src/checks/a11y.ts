import { AxeBuilder } from "@axe-core/playwright";
import type { Result } from "axe-core";
import type { Page } from "playwright";
import type { A11yViolation } from "../types.js";

export type A11yOptions = { scope: string; ignore: string[] };

export type A11yResult = {
  violations: A11yViolation[];
  /** Elements whose contrast axe could not measure, e.g. text over a gradient or an image. */
  contrastUnchecked: number;
};

export async function checkA11y(page: Page, opts: A11yOptions): Promise<A11yResult> {
  let builder = new AxeBuilder({ page });
  if (opts.scope && opts.scope !== "body") builder = builder.include(opts.scope);
  for (const sel of opts.ignore) builder = builder.exclude(sel);

  const { violations, incomplete } = await builder.analyze();
  const contrastUnchecked =
    incomplete.find((r: Result) => r.id === "color-contrast")?.nodes.length ?? 0;
  const found: A11yViolation[] = violations.map((v: Result) => ({
    id: v.id,
    impact: v.impact ?? "minor",
    severity: v.impact === "critical" || v.impact === "serious" ? "error" : "warning",
    count: v.nodes.length,
    sample: String(v.nodes[0]?.target?.[0] ?? ""),
    targets: v.nodes.map((n) => n.target.join(" ")),
    help: v.help,
    helpUrl: v.helpUrl.split("?")[0] ?? v.helpUrl,
  }));
  return { violations: found, contrastUnchecked };
}
