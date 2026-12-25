import type { Page } from "playwright";
import type { TokenFinding, TokenFindingKind } from "../types.js";

export type TokensOptions = {
  scope: string;
  props: string[];
  ignore: string[];
  includeThirdParty: boolean;
  strictTokens: boolean;
  tokenPrefix?: string;
  betaTokenKinds: string[];
};

export type TokensResult = {
  findings: TokenFinding[];
  skippedSheets: number;
  inspectedRules: number;
  unmatchedRules: number;
  truncated: TokenFindingKind[];
};

export async function checkTokens(page: Page, opts: TokensOptions): Promise<TokensResult> {
  return page.evaluate(collect, opts);
}

// Re-run per matrix cell: theme-scoped blocks can define a token only under one
// scheme, so a token that resolves in light may be undefined in dark.
export function mergeTokens(a: TokensResult, b: TokensResult): TokensResult {
  const seen = new Set(a.findings.map(key));
  const findings = a.findings.slice();
  for (const f of b.findings) {
    if (!seen.has(key(f))) {
      seen.add(key(f));
      findings.push(f);
    }
  }
  return {
    findings,
    skippedSheets: Math.max(a.skippedSheets, b.skippedSheets),
    inspectedRules: Math.max(a.inspectedRules, b.inspectedRules),
    unmatchedRules: Math.max(a.unmatchedRules, b.unmatchedRules),
    truncated: [...new Set([...a.truncated, ...b.truncated])],
  };
}

const key = (f: TokenFinding) => `${f.kind}|${f.property}|${f.value}|${f.selector}`;

function collect(o: TokensOptions): TokensResult {
  const NAMED = new Set(
    ("aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen").split(" "),
  );
  const KEYWORDS = new Set([
    "inherit", "initial", "unset", "revert", "revert-layer",
    "currentcolor", "transparent", "none", "auto",
  ]);
  const FUNCS = /\b(rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|color-mix)\s*\(/i;
  const NUMERIC = /\b(rgba?|hsla?|hwb|lab|lch|oklab|oklch)\(\s*[-+.\d]/i;
  const VAR = /var\((?:[^()]|\([^()]*\))*\)/g;
  const HEX = /#[0-9a-f]{3,8}\b/i;
  // Fully transparent is the absence of a colour (what `transparent` compiles to), not a value a token should own.
  const CLEAR = /^(rgba?\(\s*0[\s,]+0[\s,]+0\s*[,/]\s*0(\.0+)?%?\s*\)|#0{4}(0{4})?)$/;

  // A var() inside a shorthand leaves the longhand empty in the CSSOM, so the
  // shorthand is read instead when that happens.
  const SHORTHANDS: Record<string, string[]> = {
    "background-color": ["background"],
    "border-color": ["border"],
    "border-top-color": ["border-top", "border"],
    "border-right-color": ["border-right", "border"],
    "border-bottom-color": ["border-bottom", "border"],
    "border-left-color": ["border-left", "border"],
    "outline-color": ["outline"],
    "text-decoration-color": ["text-decoration"],
  };
  const SIDE = /^border-(top|right|bottom|left)-color$/;

  // Beta. Each list is a shorthand followed by its longhands: the shorthand is
  // read first, so padding: 13px is one finding and not four.
  const SIDES = ["top", "right", "bottom", "left"];
  const SIZES: Record<string, string[][]> = {
    space: [
      ["padding", ...SIDES.map((s) => `padding-${s}`)],
      ["margin", ...SIDES.map((s) => `margin-${s}`)],
      ["gap", "row-gap", "column-gap"],
    ],
    radius: [[
      "border-radius", "border-top-left-radius", "border-top-right-radius",
      "border-bottom-right-radius", "border-bottom-left-radius",
    ]],
    type: [["font-size"], ["line-height"], ["letter-spacing"]],
  };
  // ponytail: the allow-list is 0, percentages and up to 1px; pill radii (999px),
  // em sizes and calc() terms are reported too. Tune it on real apps before this leaves beta.
  function isSize(value: string): boolean {
    const rest = value.replace(VAR, "");
    for (const [, n, unit] of rest.matchAll(/(-?\d*\.?\d+)([a-z]+)/gi)) {
      const size = Math.abs(Number(n));
      if (size > 0 && !(unit!.toLowerCase() === "px" && size <= 1)) return true;
    }
    return false;
  }

  // run() has already checked that the scope matches and the ignore selectors parse.
  const scopeEl = document.querySelector(o.scope) as HTMLElement;
  // The default scope means the whole page, so rules on html and :root count too.
  const roots: Element[] =
    scopeEl === document.body ? [document.documentElement, scopeEl] : [scopeEl];

  const ignored: Element[] = [];
  for (const sel of o.ignore) scopeEl.querySelectorAll(sel).forEach((e) => ignored.push(e));
  const isIgnored = (el: Element) => ignored.some((i) => i === el || i.contains(el));

  function elementPath(el: Element): string {
    const parts: string[] = [];
    let cur: Element | null = el;
    for (let i = 0; i < 4 && cur && cur !== document.documentElement; i++) {
      let s = cur.tagName.toLowerCase();
      if (cur.id) s += `#${cur.id}`;
      else {
        const cls = Array.from(cur.classList).slice(0, 2);
        if (cls.length) s += `.${cls.join(".")}`;
      }
      const tid = cur.getAttribute("data-testid");
      if (tid) s += `[data-testid=${tid}]`;
      parts.unshift(s);
      cur = cur.parentElement;
    }
    const path = parts.join(" > ") || "html";
    return path.length > 120 ? `…${path.slice(-119)}` : path;
  }

  // querySelectorAll can't match ::before or :hover, so match on a stripped
  // selector to find the elements the rule applies to, and report the original.
  const STATE = /:(hover|active|focus|focus-visible|focus-within|visited|link|target|checked|disabled|enabled|indeterminate|placeholder-shown|autofill|user-invalid|user-valid)(?![\w-])/gi;

  function matchable(sel: string): string {
    return sel
      .replace(/::[a-z-]+(\([^)]*\))?/gi, "")
      // :not(.x:hover) holds for every element at rest, so that argument goes whole.
      .replace(/:not\(([^()]*)\)/gi, (all: string, list: string) => {
        const args = list.split(",");
        const kept = args.filter((a) => a.search(STATE) < 0);
        return kept.length === args.length ? all : kept.length ? `:not(${kept.join(",")})` : "";
      })
      .replace(
        STATE,
        (state: string, _name: string, at: number, all: string) => {
          // A state that is a whole argument of :is()/:has()/:not() can't just
          // go, the empty argument would not parse; "any element" stands in.
          const before = all.slice(0, at);
          const nested = before.split("(").length > before.split(")").length;
          const whole = /[(,]\s*$/.test(before) && /^\s*[),]/.test(all.slice(at + state.length));
          return nested && whole ? "*" : "";
        },
      )
      // :not(:hover) is every element at rest, :not(*) would be none of them.
      .replace(/:not\(\s*\*(\s*,\s*\*)*\s*\)/gi, "")
      // What is left empty stood for any element: :where() after :where(:not(:hover)),
      // or the whole selector when it was only ::selection or :focus-visible.
      .replace(/([(,])\s*(?=[),])/g, "$1*")
      .split(",")
      .map((s) => s.trim() || "*")
      .join(", ");
  }

  let unmatchedRules = 0;

  // Throws when the browser cannot parse what matchable() left.
  function find(sel: string): Element[] {
    const m = matchable(sel);
    return [
      ...roots.filter((e) => e.matches(m)),
      ...Array.from(scopeEl.querySelectorAll(m)),
    ].filter((e) => !isIgnored(e));
  }

  function match(sel: string): Element[] {
    try {
      return find(sel);
    } catch {
      unmatchedRules++;
      return [];
    }
  }

  // Variables set by a ::before or :hover rule never show in the computed style
  // of the element at rest, so they are collected here: name -> the elements
  // such a rule applies to.
  const stateVars = new Map<string, Set<Element>>();
  function collectStateVars(rules: CSSRuleList) {
    for (const rule of Array.from(rules)) {
      const nested = (rule as CSSGroupingRule).cssRules;
      if (nested) collectStateVars(nested);
      const { style, selectorText } = rule as CSSStyleRule;
      if (!style || typeof selectorText !== "string") continue;
      if (!selectorText.includes("::") && selectorText.search(STATE) < 0) continue;
      const names = Array.from(style).filter((n) => n.startsWith("--"));
      if (!names.length) continue;
      let els: Element[] = [];
      try {
        els = find(selectorText);
      } catch {
        // counted as not checked when walk() gets to it
      }
      for (const name of names) {
        const set = stateVars.get(name) ?? new Set<Element>();
        els.forEach((e) => set.add(e));
        stateVars.set(name, set);
      }
    }
  }
  // ponytail: lenient on purpose. A variable set on :hover and used at rest by
  // the same element or one inside it is taken as defined; a false error is worse.
  function setByState(el: Element, name: string): boolean {
    const set = stateVars.get(name);
    for (let cur: Element | null = el; set && cur; cur = cur.parentElement) {
      if (set.has(cur)) return true;
    }
    return false;
  }

  // What a property is set to in one rule or style attribute, and under which
  // name it was written. Empty when there is nothing to check.
  function read(style: CSSStyleDeclaration, prop: string): { value: string; prop: string } {
    const value = style.getPropertyValue(prop).trim();
    if (value) {
      // border: 1px solid red sets border-color and all four sides; one finding is enough.
      const dup =
        SIDE.test(prop) &&
        o.props.includes("border-color") &&
        style.getPropertyValue("border-color").trim() === value;
      return { value: dup ? "" : value, prop };
    }
    for (const short of SHORTHANDS[prop] ?? []) {
      const v = style.getPropertyValue(short).trim();
      if (v.includes("var(")) return { value: v, prop: short };
    }
    return { value: "", prop };
  }

  function varRefs(value: string): { name: string; fallback: boolean }[] {
    const out: { name: string; fallback: boolean }[] = [];
    const re = /var\(\s*(--[\w-]+)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(value))) {
      // fallback = a comma at depth 0 inside this var()
      let depth = 1;
      let fallback = false;
      for (let i = m.index + 4; i < value.length && depth > 0; i++) {
        const c = value[i];
        if (c === "(") depth++;
        else if (c === ")") depth--;
        else if (c === "," && depth === 1) {
          fallback = true;
          break;
        }
      }
      out.push({ name: m[1]!, fallback });
    }
    return out;
  }

  function isLiteral(value: string): boolean {
    // What is written beside a var() is looked at too: border: var(--w) solid red.
    const mixed = value.includes("var(");
    // url(#fade) is a reference to a gradient or pattern, not a colour.
    const v = value.replace(VAR, "").replace(/url\([^)]*\)/gi, "").trim().toLowerCase();
    if (!v || KEYWORDS.has(v) || CLEAR.test(v)) return false;
    // With its var() taken out, rgb(var(--ink) / 50%), color-mix() or rgb(from ...)
    // is not a colour of its own; only a function that starts with a number is.
    if (HEX.test(v) || (mixed ? NUMERIC.test(v) : FUNCS.test(v))) return true;
    return v.split(/[\s,()/]+/).some((w) => NAMED.has(w));
  }

  const findings: TokenFinding[] = [];
  const seen = new Set<string>();
  const counts: Record<string, number> = {};
  const truncated = new Set<TokenFindingKind>();

  function add(f: TokenFinding) {
    const k = `${f.kind}|${f.property}|${f.value}|${f.selector}`;
    if (seen.has(k)) return;
    counts[f.kind] = (counts[f.kind] ?? 0) + 1;
    if (counts[f.kind]! > 50) {
      truncated.add(f.kind);
      return;
    }
    seen.add(k);
    findings.push(f);
  }

  // live is false inside a media query that does not match right now: what a
  // variable resolves to there cannot be read off the page.
  function reportVars(
    value: string, prop: string, selector: string, els: Element[], style: CSSStyleDeclaration, live = true,
  ) {
    for (const ref of varRefs(value)) {
      // Set in this same rule, so defined wherever the rule applies. Reading it
      // off the element would miss a ::before or :hover rule's own variable.
      if (style.getPropertyValue(ref.name).trim() !== "") continue;
      if (o.tokenPrefix && !ref.name.startsWith(o.tokenPrefix)) {
        add({
          kind: "non-token-var", severity: "warning", property: prop, value,
          token: ref.name, selector, elements: els.length, sample: elementPath(els[0]!),
        });
        continue; // already flagged; an undefined-token line on top is just noise
      }
      if (!live) continue;
      const undef = els.filter(
        (el) => getComputedStyle(el).getPropertyValue(ref.name).trim() === "" && !setByState(el, ref.name),
      );
      if (!undef.length) continue;
      add(
        ref.fallback
          ? {
              kind: "fallback-used", severity: "warning", property: prop, value,
              token: ref.name, selector, elements: undef.length, sample: elementPath(undef[0]!),
            }
          : {
              kind: "undefined-token", severity: "error", property: prop, value,
              token: ref.name, selector, elements: undef.length, sample: elementPath(undef[0]!),
            },
      );
    }
  }

  // Beta: sizes written as numbers. Warnings only, whatever strictTokens says.
  function reportSizes(style: CSSStyleDeclaration, selector: string, els: () => Element[]) {
    for (const group of o.betaTokenKinds.flatMap((kind) => SIZES[kind] ?? [])) {
      const short = style.getPropertyValue(group[0]!).trim();
      for (const prop of short ? [group[0]!] : group.slice(1)) {
        const value = style.getPropertyValue(prop).trim();
        if (!isSize(value) || !els().length) continue;
        add({
          kind: "hardcoded-size", severity: "warning", property: prop, value,
          selector, elements: els().length, sample: elementPath(els()[0]!),
        });
      }
    }
  }

  let skippedSheets = 0;
  let inspectedRules = 0;

  function thirdParty(sheet: CSSStyleSheet): boolean {
    const href = sheet.href ?? "";
    const owner = sheet.ownerNode as Element | null;
    const vite = owner?.getAttribute?.("data-vite-dev-id") ?? "";
    return href.includes("node_modules") || vite.includes("node_modules");
  }

  function walk(rules: CSSRuleList, live = true) {
    for (const rule of Array.from(rules)) {
      const nested = (rule as CSSGroupingRule).cssRules;
      const media = (rule as CSSMediaRule).media;
      if (nested) walk(nested, live && (!media || matchMedia(media.mediaText).matches));
      const style = (rule as CSSStyleRule).style;
      const selectorText = (rule as CSSStyleRule).selectorText;
      if (!style || typeof selectorText !== "string") continue;
      inspectedRules++;
      let els: Element[] | null = null;
      reportSizes(style, selectorText, () => (els ??= match(selectorText)));
      for (const name of o.props) {
        const { value, prop } = read(style, name);
        if (!value) continue;
        if (els === null) els = match(selectorText);
        if (!els.length) break;
        if (value.includes("var(")) reportVars(value, prop, selectorText, els, style, live);
        if (isLiteral(value)) {
          add({
            kind: "hardcoded",
            severity: o.strictTokens ? "error" : "warning",
            property: prop, value, selector: selectorText,
            elements: els.length, sample: elementPath(els[0]!),
          });
        }
      }
    }
  }

  for (const sheet of Array.from(document.styleSheets)) {
    try {
      collectStateVars(sheet.cssRules);
    } catch {
      // cross-origin sheet, counted below
    }
  }

  for (const sheet of Array.from(document.styleSheets)) {
    try {
      if (!o.includeThirdParty && thirdParty(sheet)) continue;
      const rules = sheet.cssRules;
      if (!rules) continue;
      walk(rules);
    } catch {
      skippedSheets++; // cross-origin sheet, rules are not readable
    }
  }

  const inScope = [scopeEl, ...Array.from(scopeEl.querySelectorAll("[style]"))].filter(
    (e) => e.hasAttribute?.("style") && !isIgnored(e),
  );
  for (const el of inScope) {
    const style = (el as HTMLElement).style;
    reportSizes(style, `${elementPath(el)} [style]`, () => [el]);
    for (const name of o.props) {
      const { value, prop } = read(style, name);
      if (!value) continue;
      const selector = `${elementPath(el)} [style]`;
      if (value.includes("var(")) reportVars(value, prop, selector, [el], style);
      if (isLiteral(value)) {
        add({
          kind: "hardcoded",
          severity: o.strictTokens ? "error" : "warning",
          property: prop, value, selector, elements: 1, sample: elementPath(el),
        });
      }
    }
  }

  return { findings, skippedSheets, inspectedRules, unmatchedRules, truncated: Array.from(truncated) };
}

