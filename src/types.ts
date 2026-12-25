export type Severity = "error" | "warning";
export type FailOn = "error" | "warning" | "none";
export type BrowserName = "chromium" | "firefox" | "webkit";

export type TokenFindingKind =
  | "undefined-token"
  | "hardcoded"
  /** Beta: a spacing, radius or type size written as a number, from betaTokenKinds. */
  | "hardcoded-size"
  | "fallback-used"
  | "non-token-var";

export type TokenFinding = {
  kind: TokenFindingKind;
  severity: Severity;
  property: string;
  value: string;
  token?: string;
  selector: string;
  elements: number;
  sample: string;
  /** Beta: listed in the baseline file, so left out of the counts and the verdict. */
  known?: true;
};

export type TokenKind = "space" | "radius" | "type";

export type LayoutFindingKind =
  | "page-overflow"
  | "text-overflow"
  | "clipped"
  | "offscreen"
  | "target-size";

export type LayoutFinding = {
  kind: LayoutFindingKind;
  severity: Severity;
  message: string;
  sample: string;
  /** How many elements with this path have the problem, set when it is more than one. */
  elements?: number;
  /** Beta: listed in the baseline file, so left out of the counts and the verdict. */
  known?: true;
};

export type A11yViolation = {
  id: string;
  impact: string;
  severity: Severity;
  count: number;
  sample: string;
  /** Every element the rule failed on. */
  targets: string[];
  help: string;
  helpUrl: string;
  /** Beta: every target is in the baseline file, so left out of the counts and the verdict. */
  known?: true;
};

export type Cell = { viewport: string; scheme: string };

export type WaitUntil = "load" | "domcontentloaded" | "networkidle";

export type Report = {
  /** ui-assert version that wrote the report. */
  version: string;
  url: string;
  /** Where the page ended up, set only when it is not the URL asked for. */
  finalUrl?: string;
  /** The page's <title>. */
  title?: string;
  /** Config file whose options were applied, set by the CLI and the MCP server. */
  config?: string;
  browser: string;
  startedAt: string;
  durationMs: number;
  matrix: { viewports: string[]; schemes: string[] };
  tokens?: {
    findings: TokenFinding[];
    skippedSheets: number;
    inspectedRules: number;
    /** Rules left out because their selector could not be matched against the page. */
    unmatchedRules: number;
    truncated: TokenFindingKind[];
  };
  layout?: {
    cells: (Cell & {
      findings: LayoutFinding[];
      /** Visible elements that were checked. */
      elements: number;
      /** Kinds cut off at 25 findings in this cell. */
      truncated: LayoutFindingKind[];
      /** Elements past the first 5000, which were not looked at. */
      unscanned: number;
      screenshot?: string;
      /** Beta: the screenshot is scrolled to the first failing element and the failing elements are outlined. */
      annotated?: true;
    })[];
  };
  a11y?: {
    cells: (Cell & {
      violations: A11yViolation[];
      /** Elements whose contrast axe could not measure. */
      contrastUnchecked: number;
    })[];
  };
  /** Beta: the baseline file used, and whether this run wrote it. */
  baseline?: { file: string; updated?: true };
  summary: {
    errors: number; warnings: number; passed: boolean; failOn: FailOn;
    /** Beta: distinct findings left out because the baseline file lists them. */
    known?: number;
  };
};

export type RunOptions = {
  url: string;
  scope?: string;
  viewports?: string[];
  schemes?: string[];
  themeAttr?: string;
  browser?: BrowserName;
  /** A selector to wait for, or extra milliseconds. */
  wait?: string | number;
  /** When the page counts as loaded (default networkidle, carrying on if the network never goes quiet). */
  waitUntil?: WaitUntil;
  /** Limit in ms for the load, the quiet network and the wait selector (default 30000 for the load, 10000 for the others). */
  timeout?: number;
  /** A Playwright storage state file (cookies and localStorage) for logged-in pages. */
  storageState?: string;
  /** Extra HTTP headers sent with every request. */
  headers?: Record<string, string>;
  tokenPrefix?: string;
  props?: string[];
  ignore?: string[];
  includeThirdParty?: boolean;
  strictTokens?: boolean;
  tokens?: boolean;
  layout?: boolean;
  a11y?: boolean;
  out?: string;
  failOn?: FailOn;
  /** Beta: more pages to check after url in the same run; runAll() reads it, run() does not. */
  urls?: string[];
  /** Beta: a file of known findings, which are left out of the counts and the verdict. */
  baseline?: string;
  /** Beta: write this run's findings to the baseline file. */
  updateBaseline?: boolean;
  /** Beta: also report spacing, radius or type sizes written as numbers (warnings only). */
  betaTokenKinds?: TokenKind[];
  /** Beta: scroll failing-cell screenshots to the first failing element and outline the failing elements. */
  betaAnnotate?: boolean;
};

export const DEFAULT_PROPS = [
  "color",
  "background-color",
  "border-color",
  "border-top-color",
  "border-right-color",
  "border-bottom-color",
  "border-left-color",
  "outline-color",
  "fill",
  "stroke",
  "caret-color",
  "text-decoration-color",
  "accent-color",
];

export const DEFAULT_VIEWPORTS = ["375x812", "768x1024", "1280x800"];
export const DEFAULT_SCHEMES = ["light", "dark"];
