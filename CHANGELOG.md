# Changelog

## 0.2.0

### Changes that can affect an existing CI job

- Exit code 2 now means the run could not happen: bad options, nothing listening at the URL, a missing browser. Exit code 1 is only a FAIL verdict. Running with no URL is exit 2 as well.
- A page that answers with an HTTP error (404, 500 and so on) is refused with exit 2. It used to be checked like any other page.
- Node 22.12 or newer is required, because a dependency needs it.
- Runs emulate `prefers-reduced-motion: reduce`, and the page and each container that scrolls inside it are scrolled through once after load. Content that only appears on scroll is now checked, so a page can show findings it did not show before.
- A `--scope` that matches nothing, an unknown key in the config file, a viewport that is not `WxH`, or every check turned off now stop the run with exit 2.
- The same element overflowing by a different number of pixels at each viewport is one layout finding, where it used to be one per viewport. The counts on the last line follow.
- `PASS` is printed alone only when nothing was found. Otherwise it carries the counts and the rule that let them pass, for example `PASS  2 errors, 1 warning  (fail-on none)`.

### New

- `ui-assert install [browser]` downloads the browser build this version needs.
- `--storage-state <file>` and `--header 'Name: value'` for pages behind a login.
- `--wait-until load|domcontentloaded|networkidle` and `--timeout <ms>`. A page whose network never goes quiet is checked anyway.
- `--tokens`, `--layout`, `--a11y`, `--no-strict-tokens` and `--no-include-third-party` turn back what a config file set. `--no-config` skips the config file.
- `--version` and `-h`.
- The `no-preference` colour scheme.
- The MCP tool reads `ui-assert.config.json` too, and refuses a misspelt argument by name.
- A Claude Code plugin and a skill, in `.claude-plugin/` and `skills/`.
- The report names the page a redirect ended on, the config file that was used, how many elements were checked, and how many elements axe could not measure contrast on.
- JSON: `version`, `finalUrl`, `title` and `config` in the report, and `{"error": "..."}` on stdout when the exit code is 2.
- Library: `loadConfig`, `DEFAULT_VIEWPORTS`, `DEFAULT_SCHEMES` and `DEFAULT_PROPS` are exported.

### Beta

Off unless asked for. These may change in any release.

- Several URLs in one run, with one verdict and one exit code for all.
- `--baseline <file>` and `--update-baseline`: findings listed in the file are left out, so only new ones fail the run. Layout findings are listed per viewport.
- `--beta-token-kinds space,radius,type`: sizes written as numbers and not as tokens, reported as warnings.
- `--beta-annotate`: failing-cell screenshots scrolled to the first failing element, with the failing elements outlined. The MCP tool can return up to two of them as images with `screenshots: true`.

### Fixed

- Tokens: a `var()` written in a shorthand such as `background` or `border` is checked. Rules on `html`, `body` and `:root` are checked. Rules with `:focus-visible`, `:focus-within`, or a state inside `:not()`, `:is()` or `:has()` are no longer left out, and neither are rules whose selector is only a pseudo, such as `::selection` or `:focus-visible`. A literal colour written beside a `var()`, as in `border: var(--w) solid red`, is reported.
- Tokens: an undefined token inside a media query is only reported where the query matches. A variable set by another `::before` or `:hover` rule is not reported as undefined.
- Tokens: a rule that sets the variable it uses is not reported as undefined, `fill: url(#id)` is not reported as a hardcoded colour, and one `border` declaration gives one finding, not five.
- Layout: visually hidden elements (`.sr-only`, skip links and other controls parked off the left or top edge, anything there with `aria-hidden` or `inert`) are no longer reported. Other content off the left or top edge is a warning. Only the outermost off-screen element is reported, not each of its children, unless a child extends further.
- Layout: the `--scope` element itself is checked, not only what is inside it. Inline elements are no longer reported as overflowing text in Firefox.
- Layout: where `overflow-x` on `html` or `body` hides what extends past the edge, there is no page-overflow line; it is an error when text or controls are cut off and a warning otherwise.
- Layout: a button at least 24 pixels wide inside a sentence and an unstyled native checkbox or radio are no longer reported as small targets.
- Layout: when a limit is reached (25 findings of a kind, 5000 elements) the output says so.
- A URL typed without a scheme, such as `localhost:5173/settings`, is opened as `http://`.
- Errors are one plain line. The call log and colour codes from the browser driver are gone, and the missing-browser hint names the browser that was asked for.
- Screenshots from the run before are removed at the start of a run, their paths are absolute, and the report lists them once.
- A flag typo prints the problem and `run ui-assert --help`, not the whole usage text.
- The published package no longer includes source maps that pointed at files it did not ship.

## 0.1.0

First release: the tokens, layout and a11y checks, the command line, the config file and the MCP server.
