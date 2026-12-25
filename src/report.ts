import { basename, dirname } from "node:path";
import type { A11yViolation, Cell, LayoutFinding, Report, Severity, TokenFinding } from "./types.js";

export function formatText(report: Report): string {
  const lines: string[] = [];
  const secs = (report.durationMs / 1000).toFixed(1);
  const { viewports, schemes } = report.matrix;
  lines.push(
    `ui-assert ${report.url}  ${report.browser}  ${viewports.length} viewport${viewports.length === 1 ? "" : "s"} x ${schemes.join(",")}  (${secs}s)`,
  );
  // The page that was checked is not always the one asked for: say so, or a login screen passes unnoticed.
  if (report.finalUrl) {
    lines.push(`  redirected to ${report.finalUrl}${report.title ? `  "${report.title}"` : ""}`);
  }
  if (report.config) lines.push(`  config ${report.config}`);
  lines.push("");

  if (report.tokens) lines.push(...tokensSection(report.tokens));
  if (report.layout) lines.push(...layoutSection(report.layout));
  if (report.a11y) lines.push(...a11ySection(report.a11y));

  const { errors, warnings, passed, failOn } = report.summary;
  // A bare PASS means nothing was found; otherwise say what was, and which rule let it pass.
  const counts = errors || warnings || failOn !== "error"
    ? `  ${count(errors, "error")}, ${count(warnings, "warning")}`
    : "";
  lines.push(`${passed ? "PASS" : "FAIL"}${counts}${failOn === "error" ? "" : `  (fail-on ${failOn})`}`);
  return lines.join("\n");
}

const count = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

// "768x1024, 1280x800 dark" rather than every viewport and scheme pair spelt out.
function where(hit: Cell[], all: Cell[]): string {
  if (hit.length === all.length) return "all cells";
  const parts: string[] = [];
  for (const viewport of new Set(hit.map((c) => c.viewport))) {
    const schemes = hit.filter((c) => c.viewport === viewport).map((c) => c.scheme);
    const every = schemes.length === all.filter((c) => c.viewport === viewport).length;
    parts.push(every ? viewport : `${viewport} ${schemes.join("+")}`);
  }
  return parts.join(", ");
}

function tally(severities: Severity[]): string {
  const e = severities.filter((s) => s === "error").length;
  const w = severities.length - e;
  if (!severities.length) return "ok";
  return [e && count(e, "error"), w && count(w, "warning")].filter(Boolean).join(", ");
}

function tokensSection(tokens: NonNullable<Report["tokens"]>): string[] {
  const unmatched = tokens.unmatchedRules
    ? `, ${count(tokens.unmatchedRules, "rule")} not checked (selector not understood)`
    : "";
  const stats = `(${tokens.inspectedRules} rules inspected${unmatched}, ${count(tokens.skippedSheets, "sheet")} skipped)`;
  const head = `tokens    ${tally(tokens.findings.map((f) => f.severity))}   ${stats}`;
  if (!tokens.findings.length) return [head, ""];

  const lines = [head];
  for (const f of tokens.findings) {
    lines.push(
      `  ${pad(f.severity, 8)} ${pad(describe(f), 36)} ${pad(f.property, 22)} ${pad(f.selector, 24)} ${count(f.elements, "element")}`.trimEnd(),
    );
  }
  for (const kind of tokens.truncated) lines.push(`  … more ${kind} findings truncated at 50`);
  lines.push("");
  return lines;
}

function describe(f: TokenFinding): string {
  switch (f.kind) {
    case "undefined-token":
      return `undefined token ${f.token}`;
    case "fallback-used":
      return `fallback used for ${f.token}`;
    case "non-token-var":
      return `non-token custom property ${f.token}`;
    case "hardcoded":
      return `hardcoded ${f.value}`;
  }
}

function layoutSection(layout: NonNullable<Report["layout"]>): string[] {
  // The same finding usually shows up in every cell; one line per distinct
  // problem, listing where it happened.
  const merged = new Map<string, { cells: Cell[]; f: LayoutFinding }>();
  for (const cell of layout.cells) {
    for (const f of cell.findings) {
      const k = `${f.kind}|${f.sample}|${f.message}`;
      const entry = merged.get(k) ?? { cells: [], f };
      entry.cells.push(cell);
      merged.set(k, entry);
    }
  }
  // The count shows how much of the page was looked at: an empty app shell is a handful.
  const elements = Math.max(0, ...layout.cells.map((c) => c.elements));
  const head = `layout    ${tally([...merged.values()].map((m) => m.f.severity))}   (${count(elements, "element")} checked)`;
  const notes: string[] = [];
  for (const kind of new Set(layout.cells.flatMap((c) => c.truncated))) {
    notes.push(`  … more ${kind} findings truncated at 25`);
  }
  const unscanned = Math.max(0, ...layout.cells.map((c) => c.unscanned));
  if (unscanned) notes.push(`  … only the first 5000 elements were checked, ${unscanned} more were not`);
  if (!merged.size) return [head, ...notes, ""];

  const lines = [head];
  for (const { cells, f } of merged.values()) {
    lines.push(
      `  ${pad(`[${where(cells, layout.cells)}]`, 30)} ${pad(f.severity, 8)} ${pad(f.message, 44)} ${f.sample}`.trimEnd(),
    );
  }
  lines.push(...notes);
  // One line for the screenshots: a finding seen in several cells has several, not one.
  const shots = layout.cells.flatMap((c) => (c.screenshot ? [c.screenshot] : []));
  if (shots[0]) lines.push(`  screenshots in ${dirname(shots[0])}: ${shots.map((s) => basename(s)).join(", ")}`);
  lines.push("");
  return lines;
}

function a11ySection(a11y: NonNullable<Report["a11y"]>): string[] {
  // The same violation repeats in most cells; collapse it to one line listing them.
  const merged = new Map<string, { cells: Cell[]; v: A11yViolation }>();
  for (const cell of a11y.cells) {
    for (const v of cell.violations) {
      const entry = merged.get(v.id) ?? { cells: [], v };
      entry.cells.push(cell);
      merged.set(v.id, entry);
    }
  }
  // Not a failure: axe cannot read a contrast ratio off a gradient or an image.
  const unchecked = Math.max(0, ...a11y.cells.map((c) => c.contrastUnchecked));
  const note = unchecked ? `   (contrast not measured on ${count(unchecked, "element")})` : "";
  const head = `a11y      ${tally([...merged.values()].map((m) => m.v.severity))}${note}`;
  if (!merged.size) return [head, ""];

  const lines = [head];
  for (const { cells, v } of merged.values()) {
    lines.push(
      `  ${pad(`[${where(cells, a11y.cells)}]`, 30)} ${pad(v.impact, 9)} ${pad(v.id, 20)} ${count(v.count, "node")}  ${pad(v.sample, 20)} ${v.help}  ${v.helpUrl}`.trimEnd(),
    );
  }
  lines.push("");
  return lines;
}

const pad = (s: string, n: number) => (s.length >= n ? s : s + " ".repeat(n - s.length));
