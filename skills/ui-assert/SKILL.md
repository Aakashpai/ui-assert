---
name: ui-assert
description: Check a rendered web page with ui-assert for design-token misuse, undefined CSS custom properties, overflow and clipping at mobile, tablet and desktop sizes in light and dark mode, tap targets under 24x24, and axe accessibility violations. Use after changing CSS, components, layout or theming in a web app, before saying the UI work is done, and when asked whether a page is responsive, works in dark mode, follows the design tokens or is accessible. The page must be served at a URL (dev server, preview build or Storybook).
---

# ui-assert

ui-assert opens a URL in a real browser and runs it at every viewport and colour scheme. It returns a few lines of text that end in `PASS` or `FAIL`. Use it to show that a UI change works, instead of guessing or taking screenshots.

## When to use it

- You changed styles, components, layout or theme code and are about to report the task as done.
- The user asks whether a page is responsive, works in dark mode, uses the design tokens, or is accessible.

Skip it when the change renders no UI or the page can't be served locally. It also can't judge whether a design looks good, only whether the page is broken.

## 1. Get a URL

The page must already be served.

- Check for a running dev server first. If there isn't one, start the project's dev script in the background and wait until the URL responds.
- Use the route that renders what you changed. For a single component, a Storybook story is the most focused target: `http://localhost:6006/iframe.html?id=<story-id>&viewMode=story`, with scope `#storybook-root`.
- Make sure the URL shows the real page. ui-assert refuses HTTP error responses, and when the page redirects, the second line of the verdict says `redirected to <url>` with the page title. But single-page-app dev servers answer 200 for every route, and a login screen can be a 200 too, so a wrong URL can still PASS. For a page behind a login, pass `storageState` or `headers`, and set `wait` to a selector only the signed-in page has.

## 2. Run it

If the MCP tool is connected, call it:

```
ui_assert({ url: "http://localhost:5173/settings", scope: "main" })
```

Otherwise use the CLI:

```
npx ui-assert http://localhost:5173/settings --scope main
```

Both read `ui-assert.config.json` from the working directory, and options you pass override it. When a config file was used, the verdict names it on a `config` line under the header. Check that file before adding options of your own.

Exit codes for the CLI: 0 is PASS, 1 is FAIL, and 2 means the run couldn't happen (bad options, nothing served, an HTTP error page, a scope that matches nothing, or a missing browser). The MCP tool reports that last case as a tool error, not a verdict.

| Option (MCP / CLI) | Use it for |
| --- | --- |
| `scope` / `--scope` | A CSS selector for the part you changed. Smaller is faster and less noisy. |
| `ignore` / `--ignore` | Dev-only overlays and third-party widgets you don't own. |
| `themeAttr` / `--theme-attr` | Apps that switch theme with an attribute such as `data-theme`, not `prefers-color-scheme`. |
| `tokenPrefix` / `--token-prefix=--ds-` | Report any `var()` that isn't a design-system token. On the CLI it needs the `=` form. |
| `wait` / `--wait` | A selector, or a number of milliseconds (at most 60000), to wait for when content loads late. |
| `waitUntil` / `--wait-until`, `timeout` / `--timeout` | `load`, `domcontentloaded` or `networkidle` (the default), and the limit in milliseconds, for a page that loads slowly. |
| `storageState` / `--storage-state`, `headers` / `--header 'Name: value'` | Pages behind a login: a Playwright storage state file, or extra HTTP headers. |
| `viewports`, `schemes` | Fewer cells while you iterate, such as `["375x812"]`. On the CLI these are comma-separated lists. Schemes are `light`, `dark` and `no-preference`. |
| `format: "json"` / `--json` | The full per-cell report, when the text isn't enough. |

While you iterate, run one viewport with a tight scope. Before reporting, run the full default set once (375x812, 768x1024, 1280x800, each in light and dark).

## 3. Read the verdict

```
ui-assert http://127.0.0.1:8123/broken.html  chromium  3 viewports x light,dark  (4.8s)

tokens    1 error, 1 warning   (9 rules inspected, 0 sheets skipped)
  warning  hardcoded rgb(194, 24, 91)           color                  .badge                   1 element
  error    undefined token --surface            background-color       .card                    1 element

layout    3 errors, 1 warning   (20 elements checked)
  [375x812]                      error    horizontal page overflow +161px              document
  [all cells]                    error    text overflows box  318 > 180px              body > main > div.card > p.price
  [all cells]                    warning  target 16x16 smaller than 24x24              body > main > div.card > button.close
  [375x812]                      error    extends past viewport by 161px               body > main > table.compare
  screenshots in /tmp/ui-assert-out: 375x812-light.png, 375x812-dark.png, 768x1024-light.png, 768x1024-dark.png, 1280x800-light.png, 1280x800-dark.png

a11y      1 error   (contrast not measured on 1 element)
  [all cells]                    critical  image-alt            1 node   img                  Images must have alternative text  https://dequeuniversity.com/rules/axe/4.14/image-alt

FAIL  5 errors, 2 warnings
```

- **tokens**: each line gives the finding, the CSS property, the rule's selector and how many elements it affects.
  - `undefined token` (error): the token is used but not defined for those elements in that theme.
  - `fallback used for` (warning): the same problem, hidden by the `var()` fallback.
  - `hardcoded` (warning, or error with `strictTokens`): a literal colour instead of a token.
  - `non-token custom property` (warning): a `var()` without the token prefix. It only appears when `tokenPrefix` is set.
- **First lines**: the URL, the browser, the viewports and schemes, then `redirected to` and `config` lines when they apply. Check they show the page you meant.
- **Counts in brackets**: rules inspected, elements checked, and elements where contrast could not be measured. A very small number means the page was nearly empty when it was checked.
- **layout**: the `[...]` prefix says which viewports and schemes the finding occurred in. `all cells` means everywhere, and a viewport without a scheme means both schemes. The kinds are page overflow, text overflowing or clipped, content clipped vertically, elements past the viewport edge, and small tap targets. The `screenshots in` line lists one image per cell that had a layout error.
- **a11y**: each line gives the impact, the axe rule id, the node count, a sample element, what the rule asks for and a help URL. Critical and serious are errors.
- **Last line**: `PASS`, or `FAIL` with counts of distinct problems. A `PASS` followed by counts and `(fail-on ...)` means problems were found and the fail-on setting let them through.

A finding that appears in only one scheme usually means that theme's token set is incomplete.

## 4. Fix the source, then run it again

| Finding | Fix |
| --- | --- |
| undefined token, or fallback in use | Define the token in the token source for every theme, or switch to the existing token that was meant. Never replace it with a literal. |
| hardcoded | Use the matching existing token. If none fits, say so; don't invent one silently. |
| page overflow, or past the viewport edge | Find the fixed width, `min-width`, unbroken long text or negative margin. Use `max-width: 100%`, `min-width: 0` on flex children, `flex-wrap` or `overflow-wrap: anywhere`. |
| text overflows or is clipped | Let the box grow or wrap, or truncate on purpose with `text-overflow: ellipsis`. |
| target smaller than 24x24 | Add padding or a minimum size to the interactive element itself. |
| a11y | Follow the rule's help text and URL. Fix contrast through the theme's token values, not per element. |

Open a screenshot only when the text line isn't enough, because an image costs far more context than the text.

Run it again until it passes. If something remains, it should be either a known blind spot (below) or a problem that existed before your change. Report it rather than hiding it.

## Rules

- Don't turn a FAIL into a PASS by adding your own components to `ignore`, setting `failOn: "none"`, turning a check off, shrinking the viewport and scheme set, or writing a baseline file (`baseline`, `updateBaseline`, beta) over findings your change caused.
- Do not commit `ui-assert-out/`. It holds the screenshots of failing cells and is cleared at the start of each run. Add it to `.gitignore` if it is not there.
- Mention pre-existing findings unrelated to your change. Fix them only if asked.
- End with the verdict for the user: the final `PASS` line, or the remaining findings and why they remain.

## Blind spots

- It only checks what is in the DOM after load and one scroll through the page. Modals and other routes aren't checked until they are on the page, so use a URL or story that renders them, or set `wait`.
- A token finding does not say which scheme it happened in. Run one scheme at a time to find out.
- Runs emulate reduced motion, so animations behind `prefers-reduced-motion: no-preference` are not seen.
- The tokens and layout checks don't see Shadow DOM or `adoptedStyleSheets`. axe does see Shadow DOM.
- Cross-origin stylesheets without CORS can't be read. They show up as "sheets skipped" in the tokens line.
- `color-mix()` and relative colour syntax are reported as hardcoded even when every argument is a `var()`. Treat those as false positives.
- `themeAttr` is applied after load. If dark cells look exactly like light ones, the app probably reads its theme only once, at startup.

## Troubleshooting

Each of these is one line of output, with exit code 2 on the CLI or a tool error from MCP.

- `the chromium browser is not installed`: run `npx ui-assert install chromium` (or the browser the message names).
- `could not reach <url>: nothing is listening there`: start the dev server, or fix the port.
- `<url> responded 404` (or another status): the route is wrong, or the server is serving an error page.
- `scope "<selector>" matched nothing`: the selector is wrong for this page, or the page that loaded is not the one you meant.
- `wait selector "<selector>" did not appear`: the content never rendered, or the page is a login screen.
- `unknown key` in a config file or a refused tool argument: option names are camelCase, such as `failOn`.
