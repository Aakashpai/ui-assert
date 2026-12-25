# ui-assert

[![npm](https://img.shields.io/npm/v/ui-assert)](https://www.npmjs.com/package/ui-assert)

`ui-assert` opens a page you are already serving in a real browser, at three viewport sizes in light and dark, and prints a short text verdict on its design tokens, layout and accessibility. It exits 0, 1 or 2, so a script, a CI job or a coding agent can act on the result.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Aakashpai/ui-assert/main/docs/demo-dark.png" />
  <img src="https://raw.githubusercontent.com/Aakashpai/ui-assert/main/docs/demo-light.png" alt="Terminal output of ui-assert for a page with an undefined token, a hard-coded colour, horizontal overflow, a tiny tap target and a missing alt text, ending in FAIL 5 errors, 2 warnings" width="100%" />
</picture>

The picture is the text of a real run against [docs/demo/broken.html](docs/demo/broken.html), a small page in this repository. The two lines longer than 124 columns are wrapped at a space, with the rest indented. The same run as text, unwrapped:

```
$ ui-assert http://127.0.0.1:8123/broken.html --out /tmp/ui-assert-out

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

- **tokens**: a token that is used but not defined in one theme (here `--surface` has no value in dark), and colours written as literals.
- **layout**: page overflow, text that overflows or is clipped, and tap targets under 24x24, at every viewport and colour scheme.
- **a11y**: axe-core, run once per viewport and scheme on your machine. No account is needed.

Static linters such as stylelint read your source and catch literal colours and unknown custom properties there. ui-assert reports what the browser resolved, so it also catches a token that is defined in one theme or one subtree and missing in another. The two work together.

## Quick start

```
npm i -D ui-assert        # or: yarn add -D ui-assert
npx ui-assert install     # downloads the Chromium build this version needs
npx ui-assert http://localhost:5173/
```

Node 22.12 or newer. The page must already be served: a dev server, a preview build or a Storybook story URL all work. A clean page prints three `ok` lines and `PASS`. This is [docs/demo/fixed.html](docs/demo/fixed.html):

```
ui-assert http://127.0.0.1:8123/fixed.html  chromium  3 viewports x light,dark  (4.8s)

tokens    ok   (10 rules inspected, 0 sheets skipped)

layout    ok   (21 elements checked)

a11y      ok   (contrast not measured on 2 elements)

PASS
```

`ui-assert install firefox` and `ui-assert install webkit` download the other browsers for `--browser`.

To run the two samples yourself, serve the demo folder from a clone of this repository with `python3 -m http.server 8123 --bind 127.0.0.1 --directory docs/demo`.

## Use it from an agent

The package includes an MCP server with one tool, `ui_assert`, which takes the same options as the command line in camelCase and returns the same text verdict. A FAIL is a normal result the agent can read and fix. A tool error means the run could not happen, for example the page did not load or the browser is missing.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Aakashpai/ui-assert/main/docs/agent-dark.png" />
  <img src="https://raw.githubusercontent.com/Aakashpai/ui-assert/main/docs/agent-light.png" alt="Claude Code calls the ui_assert tool, gets FAIL with one colour-contrast error in dark, edits one line of CSS, calls the tool again and gets PASS" width="100%" />
</picture>

An excerpt of a real headless Claude Code run (`claude -p`) on a small page with one contrast problem, printed from the session's JSON output, with long lines wrapped at a space. `[...]` marks what is left out: the two file reads and their results, the edit result, and the `ok` lines of both verdicts. The picture stops after the first paragraph of the closing summary.

In every setup below the browser is a separate download. Run `npx -y ui-assert install` once first.

**Claude Code, as a plugin.** This adds the MCP tool and a skill that tells Claude when to check its UI work and how to read the verdict:

```
claude plugin marketplace add Aakashpai/ui-assert
claude plugin install ui-assert@ui-assert
```

**Claude Code, MCP tool only:**

```
claude mcp add ui-assert -- npx -y -p ui-assert ui-assert-mcp
```

The `-p` is needed because the binary is called `ui-assert-mcp` but lives in the `ui-assert` package.

**Codex:**

```
codex mcp add ui-assert -- npx -y -p ui-assert ui-assert-mcp
```

or the same thing in `~/.codex/config.toml`:

```toml
[mcp_servers.ui-assert]
command = "npx"
args = ["-y", "-p", "ui-assert", "ui-assert-mcp"]
```

Codex reads skills from `~/.agents/skills`, so copy [skills/ui-assert](skills/ui-assert) there if you want the skill too.

**Cursor, or any client that reads an `mcpServers` block** (a `.mcp.json`, or Cursor's `mcp.json`):

```json
{
  "mcpServers": {
    "ui-assert": {
      "command": "npx",
      "args": ["-y", "-p", "ui-assert", "ui-assert-mcp"]
    }
  }
}
```

If the package is already a dev dependency, `"command": "ui-assert-mcp"` with no args works too and skips the registry lookup.

The tool reads `ui-assert.config.json` from the directory the server was started in, and arguments passed in the call win over it. A default run is 3 viewports x 2 schemes and takes several seconds, so while iterating pass one viewport and a `scope`. The text verdict is the cheap path: `format: "json"` returns the full report, which is several times larger.

## CI

| Exit code | Meaning |
| --- | --- |
| 0 | PASS |
| 1 | FAIL: the page was checked and something is wrong |
| 2 | The run could not happen: bad options, nothing listening at the URL, the page answered with an HTTP error, or the browser is not installed |

A run that could not happen prints one line on stderr:

```
$ npx ui-assert http://127.0.0.1:8123/nope.html
http://127.0.0.1:8123/nope.html responded 404 File not found
```

`--json` prints the full report on stdout, and `{"error": "..."}` when the exit code is 2. A small one, from `--json --viewports 375x812 --schemes light --no-layout --no-a11y` on the fixed demo page:

```json
{
  "version": "0.2.0",
  "url": "http://127.0.0.1:8123/fixed.html",
  "browser": "chromium",
  "startedAt": "2026-12-25T16:42:35.537Z",
  "durationMs": 1203,
  "matrix": {
    "viewports": [
      "375x812"
    ],
    "schemes": [
      "light"
    ]
  },
  "summary": {
    "errors": 0,
    "warnings": 0,
    "passed": true,
    "failOn": "error"
  },
  "title": "Plans",
  "tokens": {
    "findings": [],
    "skippedSheets": 0,
    "inspectedRules": 10,
    "unmatchedRules": 0,
    "truncated": []
  }
}
```

Failing cells get a screenshot in `ui-assert-out/`. Screenshots from the run before are removed at the start of each run. Add `ui-assert-out/` to your `.gitignore`.

## What it checks

**tokens.** It walks the stylesheets the page loaded and looks at the colour properties of every rule that applies to at least one element on the page, plus inline `style` attributes. Then, for every token that is referenced, it reads the computed value off the matching elements in each viewport and scheme. Stylesheets from `node_modules` are skipped unless you ask for them. There are four kinds of finding:

| Finding | Severity | Meaning |
| --- | --- | --- |
| `undefined token --x` | error | The token is used but has no value for those elements in at least one scheme. Browsers drop the declaration silently, so the element inherits something and looks almost right. |
| `fallback used for --x` | warning | The same, hidden by the fallback in `var(--x, fallback)`. |
| `hardcoded <value>` | warning, or error with `--strict-tokens` | A literal colour (`#fff`, `rgb(...)`, `white`) where a `var()` was expected. |
| `non-token custom property --x` | warning | A `var()` that does not start with `--token-prefix`. Only reported when the prefix is set. |

The default properties are `color`, `background-color`, `border-color` and the four `border-*-color`s, `outline-color`, `fill`, `stroke`, `caret-color`, `text-decoration-color` and `accent-color`. A `var()` written in the `background`, `border`, `outline` or `text-decoration` shorthand is checked too, and so is a literal colour written beside a `var()`, as in `border: var(--w) solid red`.

**layout.** For each viewport and colour scheme: horizontal page overflow, text that overflows its box or is clipped without an ellipsis, content clipped vertically, elements that extend past the viewport edge, and interactive targets smaller than 24x24 CSS pixels (WCAG 2.2, 2.5.8). Where `overflow-x` on `html` or `body` hides what extends past the edge, it is an error when text or controls are cut off and a warning otherwise. Content that sits wholly off the left or top edge is a warning, unless it is a link or control such as a skip link, or is hidden with `aria-hidden` or `inert`. The page and each container that scrolls inside it are scrolled through once after load so content that appears on scroll is checked, and runs emulate `prefers-reduced-motion: reduce` so an intro animation is not caught half way.

**a11y.** axe-core through `@axe-core/playwright`, once per viewport and scheme, because contrast changes between light and dark. Critical and serious impacts are errors, moderate and minor are warnings. When axe cannot measure contrast, for example over a gradient or an image, the line says on how many elements.

A finding that repeats is printed once with the viewports and schemes it happened in, and the last line counts distinct problems. The line under the header names the page a redirect ended on, so a login screen does not pass unnoticed.

## Options

```
ui-assert <url> [options]
ui-assert install [browser]   download the browser this version needs (default chromium)

  --scope <selector>        restrict every check to a subtree (default: body)
  --viewports <list>        default 375x812,768x1024,1280x800
  --schemes <list>          light, dark, no-preference (default light,dark)
  --theme-attr <name>       also set this attribute on <html> to the scheme name
  --browser <name>          chromium (default) | firefox | webkit
  --wait <selector|ms>      after load, wait for a selector or extra ms (default 250)
  --wait-until <event>      load | domcontentloaded | networkidle (default networkidle;
                            a page that never goes quiet is checked anyway)
  --timeout <ms>            limit for the load, the quiet network and the --wait selector
                            (default 30000 for the load, 10000 for the others)
  --storage-state <file>    Playwright storage state (cookies, localStorage) for logged-in pages
  --header 'Name: value'    extra HTTP header on every request; repeat for more
  --token-prefix=<str>      only custom properties with this prefix count as tokens
                            (use the = form, the value starts with dashes)
  --props <list>            CSS properties the tokens check inspects
  --ignore <selectors>      comma-separated selectors skipped in all checks
  --include-third-party     also inspect node_modules stylesheets
  --strict-tokens           hardcoded colours are errors instead of warnings
  --no-tokens --no-layout --no-a11y
                            turn a check off; --tokens, --layout, --a11y and
                            --no-strict-tokens turn back what a config file set
  --json                    JSON report to stdout
  --out <dir>               failing-cell screenshots (default ./ui-assert-out)
  --fail-on error|warning|none   (default error)
  --config <path>           JSON file with the same options in camelCase
                            (ui-assert.config.json in the cwd is picked up automatically)
  --no-config               do not read ui-assert.config.json
  -v, --version
  -h, --help

Beta: off unless asked for, and may change in any release.
  <url> <url> ...           several URLs in one run: a block per page, one verdict and
                            one exit code for all (urls in the config file)
  --baseline <file>         findings listed in this file are left out of the counts
                            and the verdict, so only new ones fail the run
  --update-baseline         write this run's findings to the --baseline file
  --beta-token-kinds <list> also report sizes written as numbers instead of tokens:
                            space, radius, type (warnings only)
  --beta-annotate           scroll failing-cell screenshots to the first failing
                            element and outline the failing elements

Exit codes: 0 pass, 1 fail, 2 could not run (bad options, page or browser unavailable).
```

Options that pile up are better kept in a `ui-assert.config.json` next to your `package.json`. It is read automatically by the command line and by the MCP tool, the report says which file was used, and anything passed on the command line or in the tool call wins:

```json
{
  "url": "http://localhost:5173/",
  "scope": "main",
  "themeAttr": "data-theme",
  "ignore": ["[data-agentation-root]"],
  "tokenPrefix": "--",
  "failOn": "warning"
}
```

Keys are the option names in camelCase. An unknown key or a value of the wrong type stops the run with exit code 2.

- **Logged-in pages**: pass `--storage-state <file>` (a Playwright storage state file) or `--header 'Authorization: Bearer ...'`, and `--wait <selector>` with something only the signed-in page has, so the run stops if the wrong page loaded.
- **Dev-only overlays** such as an annotation toolbar bring their own colours and tiny buttons. Keep them out with `--ignore`.
- **Storybook** stories are URLs: `ui-assert "http://localhost:6006/iframe.html?id=button--primary&viewMode=story" --scope "#storybook-root"`.
- **Gradients and shadows**: add `background-image` or `box-shadow` to `--props` if your tokens cover them.

## Beta options

These are off unless asked for and may change in any release.

- **Several URLs in one run**: `ui-assert <url> <url> ...`, or `urls` in the config file. One block per page, then one verdict and one exit code for all. With `--json` the output is `{ "passed": ..., "reports": [...] }`.
- **Baseline**: `--baseline <file> --update-baseline` writes the findings of this run to a file. After that, `--baseline <file>` leaves those findings out of the counts and the verdict, so only new ones fail the run. A layout finding is known for the viewport it was written at and for that many elements with the same path; at another viewport, or on one more element, it is new. A baseline file that is missing or that this version did not write is exit code 2.
- **Sizes written as numbers**: `--beta-token-kinds space,radius,type` also reports padding, margin, gap, border-radius, font-size, line-height and letter-spacing written as numbers and not as tokens. These are always warnings.
- **Outlined screenshots**: `--beta-annotate` scrolls each failing-cell screenshot to the first failing element and outlines the elements with a layout error. In the MCP tool, `screenshots: true` also returns up to two of them as images.

## Limitations

- Shadow DOM: stylesheets and elements inside shadow roots are not inspected by the tokens and layout checks. axe does look inside them.
- Cross-origin stylesheets cannot be read without CORS headers. They are counted and reported as skipped.
- Styles that only exist in `adoptedStyleSheets` are missed.
- A literal colour that is the fallback of a `var()`, as in `var(--x, #fff)`, is not reported as hardcoded.
- A variable set by a `:hover`, `::before` or similar rule counts as defined for every element that rule can apply to and for everything inside it, in any state.
- SVG colours set as attributes (`fill="#f00"`) are not seen, only those set in CSS or a `style` attribute. Gradients and `box-shadow` colours are not looked at unless you add those properties with `--props`.
- A token finding does not say which scheme it happened in.
- The undefined-token check reads computed styles off elements that are in the DOM. A token used only by a modal or another route is not checked until that is on the page. Drive the page there first, or use `--wait`.
- Rules inside media and container queries are inspected whether or not the query matches, except that an undefined token inside a media query is only reported at a viewport and scheme where the query matches. A rule whose selector could not be matched against the page is counted in the tokens line as not checked.
- `--theme-attr` sets the attribute after load, so an app that reads its theme once at startup may not react.
- The target-size check exempts links beside text, other targets inside a sentence when they are at least 24 pixels wide, and unstyled native checkboxes and radios. It does not implement the spacing exception from WCAG 2.5.8.
- The scroll pass stops after 100 screens and covers the first 20 containers that scroll. Content that hides again once it is scrolled away is not checked. The layout check looks at the first 5000 elements in scope and reports at most 25 findings per kind per viewport and scheme. The tokens check stops at 50 per kind. Each of these says so in the output when it is reached.
- It reports whether the page is broken, not whether the design is good.

## Programmatic use

```ts
import { run, formatText } from "ui-assert";

const report = await run({ url: "http://localhost:5173/", scope: "main" });
console.log(formatText(report));
if (!report.summary.passed) process.exit(1);
```

`run` takes the same options as the command line in camelCase and resolves to the report. `loadConfig` reads a config file, `runAll` and `formatAll` are the beta forms for several URLs, and `DEFAULT_VIEWPORTS`, `DEFAULT_SCHEMES`, `DEFAULT_PROPS` and the types are exported too.

## Changelog and licence

See [CHANGELOG.md](CHANGELOG.md). MIT licence.
