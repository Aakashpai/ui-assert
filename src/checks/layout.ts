import type { Page } from "playwright";
import type { LayoutFinding, LayoutFindingKind } from "../types.js";

export type LayoutOptions = { scope: string; ignore: string[]; betaAnnotate?: boolean };

/** Beta: set on elements with a layout error, for the outlined screenshot. run() removes it again. */
export const MARK = "data-ui-assert-mark";

const TARGETS =
  'a[href], button, input:not([type=hidden]), select, textarea, [role=button], [role=link], [role=menuitem], [role=tab], [role=checkbox], [role=radio], [role=switch], [tabindex]:not([tabindex="-1"])';

export type LayoutResult = {
  findings: LayoutFinding[];
  /** Visible elements that were checked. */
  elements: number;
  /** Kinds that hit the 25-per-kind cap. */
  truncated: LayoutFindingKind[];
  /** Elements past the first 5000, which were not looked at. */
  unscanned: number;
};

export async function checkLayout(page: Page, opts: LayoutOptions): Promise<LayoutResult> {
  return page.evaluate(collect, { ...opts, targets: TARGETS, mark: MARK });
}

function collect(o: LayoutOptions & { targets: string; mark: string }): LayoutResult {
  const findings: LayoutFinding[] = [];
  const truncated = new Set<LayoutFindingKind>();
  const counts: Record<string, number> = {};
  const seen = new Map<string, LayoutFinding>();

  function add(f: LayoutFinding, el?: Element) {
    if (o.betaAnnotate && f.severity === "error") el?.setAttribute(o.mark, "");
    const k = `${f.kind}|${f.sample}`;
    // Element paths are short, so two elements can share one: one line, with a count.
    const first = seen.get(k);
    if (first) return void (first.elements = (first.elements ?? 1) + 1);
    counts[f.kind] = (counts[f.kind] ?? 0) + 1;
    if (counts[f.kind]! > 25) {
      truncated.add(f.kind);
      return;
    }
    seen.set(k, f);
    findings.push(f);
  }

  // Same as in tokens.ts. Functions passed to page.evaluate are serialised, so
  // they can't share module scope.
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
    const path = parts.join(" > ");
    return path.length > 120 ? `…${path.slice(-119)}` : path;
  }

  // run() has already checked that the scope matches and the ignore selectors parse.
  const scopeEl = document.querySelector(o.scope) as HTMLElement;
  const vw = window.innerWidth;

  // overflow-x on html or body hides what pokes out sideways, and the page
  // does not scroll to it.
  const pageClips = [document.documentElement, document.body].some(
    (e) => getComputedStyle(e).overflowX !== "visible",
  );

  const overflow = (document.scrollingElement?.scrollWidth ?? 0) - vw;
  if (overflow > 1 && !pageClips) {
    add({
      kind: "page-overflow", severity: "error",
      message: `horizontal page overflow +${Math.round(overflow)}px`,
      sample: "document",
    });
  }

  const ignored: Element[] = [];
  for (const sel of o.ignore) scopeEl.querySelectorAll(sel).forEach((e) => ignored.push(e));
  const isIgnored = (el: Element) => ignored.some((i) => i === el || i.contains(el));

  const hasText = (el: Element) =>
    Array.from(el.childNodes).some(
      (n) => n.nodeType === 3 && (n.nodeValue ?? "").trim() !== "",
    );

  // An ancestor that clips or scrolls its content bounds what the user can
  // see, so a child poking past the viewport inside it isn't a real overflow.
  // The ancestor itself is still checked on its own turn.
  const clippedByAncestor = (el: Element) => {
    let cur = el.parentElement;
    while (cur && cur !== document.documentElement && cur !== document.body) {
      if (getComputedStyle(cur).overflowX !== "visible") return true;
      cur = cur.parentElement;
    }
    return false;
  };

  // checkVisibility accounts for opacity: 0 and visibility: hidden set on
  // ancestors, which getComputedStyle on the element alone does not.
  const visible = (el: Element, cs: CSSStyleDeclaration) => {
    if (typeof el.checkVisibility === "function") {
      return el.checkVisibility({ opacityProperty: true, visibilityProperty: true });
    }
    return cs.visibility !== "hidden" && cs.display !== "none" && cs.opacity !== "0";
  };

  const past = (r: DOMRect) => r.right > vw + 1 || r.left < -1;
  // What the page clips is lost for good when it is text or a control; a
  // decorative box that pokes out is only worth a look.
  // ponytail: reads every descendant's box; fine for the one or two elements that poke out.
  const cutsContent = (el: Element) =>
    [el, ...Array.from(el.querySelectorAll("*"))].some(
      (e) => (hasText(e) || e.matches(o.targets)) && past(e.getBoundingClientRect()),
    );
  const offscreen: { el: Element; rect: DOMRect }[] = [];
  const gone: Element[] = [];
  let elements = 0;

  // The scope element is checked too, or a scope set to the one element that changed would check nothing.
  const everything = [scopeEl, ...Array.from(scopeEl.querySelectorAll("*"))];
  const all = everything.slice(0, 5000);
  for (const el of all) {
    const tag = el.tagName.toLowerCase();
    if (tag === "script" || tag === "style" || tag === "html" || tag === "body") continue;
    if (isIgnored(el)) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) continue;
    const cs = getComputedStyle(el);
    if (!visible(el, cs)) continue;
    // Visually hidden on purpose: a 1px clipped box (.sr-only).
    if (rect.width <= 1 && rect.height <= 1 && (cs.overflowX !== "visible" || cs.clipPath !== "none")) continue;
    const path = elementPath(el);
    // Off the left or top edge, where the page cannot scroll. A skip link or
    // anything hidden from everyone is parked there on purpose; other content
    // gets one warning for the outermost element.
    if (rect.right <= 0 || rect.bottom + window.scrollY <= 0) {
      if (
        !el.closest(`${o.targets}, [aria-hidden="true"], [inert]`) &&
        !clippedByAncestor(el) &&
        !gone.some((p) => p.contains(el))
      ) {
        gone.push(el);
        add({
          kind: "offscreen", severity: "warning",
          message: "off the left or top edge, out of reach",
          sample: path,
        });
      }
      continue;
    }
    elements++;

    // An inline box has no width of its own to overflow; Firefox gives it a clientWidth of 0.
    const text = hasText(el) && cs.display !== "inline";

    if (text && el.scrollWidth > el.clientWidth + 1) {
      const ox = cs.overflowX;
      if (ox === "visible") {
        add({
          kind: "text-overflow", severity: "error",
          message: `text overflows box  ${el.scrollWidth} > ${el.clientWidth}px`,
          sample: path,
        }, el);
      } else if ((ox === "hidden" || ox === "clip") && cs.textOverflow !== "ellipsis") {
        add({
          kind: "text-overflow", severity: "warning",
          message: `text clipped  ${el.scrollWidth} > ${el.clientWidth}px`,
          sample: path,
        });
      }
    }

    if (text && el.scrollHeight > el.clientHeight + 1) {
      const oy = cs.overflowY;
      if (oy === "hidden" || oy === "clip") {
        add({
          kind: "clipped", severity: "warning",
          message: `content clipped vertically  ${el.scrollHeight} > ${el.clientHeight}px`,
          sample: path,
        });
      }
    }

    // One line for the outermost element; its children poke out for the same
    // reason, unless one of them pokes out further.
    if (
      past(rect) &&
      !clippedByAncestor(el) &&
      !offscreen.some((p) => p.el.contains(el) && rect.right <= p.rect.right + 1 && rect.left >= p.rect.left - 1)
    ) {
      offscreen.push({ el, rect });
      const over = Math.round(Math.max(rect.right - vw, -rect.left));
      const cut = pageClips && cutsContent(el);
      const note = !pageClips ? "" : cut ? ", text or controls cut off by page overflow-x" : ", hidden by page overflow-x";
      add({
        kind: "offscreen", severity: pageClips && !cut ? "warning" : "error",
        message: `extends past viewport by ${over}px${note}`,
        sample: path,
      }, el);
    }

    if (el.matches(o.targets) && (rect.width < 24 || rect.height < 24)) {
      // WCAG 2.5.8 inline exception: a target inside a sentence is sized by its text.
      // An inline-block one (a button) counts only when it is wide enough, so just
      // its height is held by the line; a 12x12 close button beside text is not.
      // A link also counts when it only sits beside other text, as it always has here.
      const parent = el.parentElement;
      const inline =
        cs.display.startsWith("inline") &&
        !!parent &&
        ((hasText(parent) && (cs.display === "inline" || rect.width >= 24)) ||
          (tag === "a" && (parent.textContent ?? "").trim() !== (el.textContent ?? "").trim()));
      // WCAG 2.5.8 user-agent exception: a checkbox or radio the page has not restyled.
      const type = el.getAttribute("type");
      const native = tag === "input" && (type === "checkbox" || type === "radio") && cs.appearance === "auto";
      if (!inline && !native) {
        add({
          kind: "target-size", severity: "warning",
          message: `target ${Math.round(rect.width)}x${Math.round(rect.height)} smaller than 24x24`,
          sample: path,
        });
      }
    }
  }

  return {
    findings,
    elements,
    truncated: Array.from(truncated),
    unscanned: everything.length - all.length,
  };
}
