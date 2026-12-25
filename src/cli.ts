#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { defined, readConfig } from "./config.js";
import { formatAll } from "./report.js";
import { BROWSERS, VERSION, explain, runAll } from "./run.js";
import {
  DEFAULT_SCHEMES, DEFAULT_VIEWPORTS,
  type BrowserName, type FailOn, type RunOptions, type TokenKind, type WaitUntil,
} from "./types.js";

const USAGE = `ui-assert <url> [options]
ui-assert install [browser]   download the browser this version needs (default chromium)

  --scope <selector>        restrict tokens + layout checks to a subtree (default: body)
  --viewports <list>        default ${DEFAULT_VIEWPORTS.join(",")}
  --schemes <list>          light, dark, no-preference (default ${DEFAULT_SCHEMES.join(",")})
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

Exit codes: 0 pass, 1 fail, 2 could not run (bad options, page or browser unavailable).`;

const OPTIONS = {
  scope: { type: "string" },
  viewports: { type: "string" },
  schemes: { type: "string" },
  "theme-attr": { type: "string" },
  browser: { type: "string" },
  wait: { type: "string" },
  "wait-until": { type: "string" },
  timeout: { type: "string" },
  "storage-state": { type: "string" },
  header: { type: "string", multiple: true },
  "token-prefix": { type: "string" },
  props: { type: "string" },
  ignore: { type: "string" },
  // allowNegative gives each of these a --no- form, so a flag can undo a config value.
  "include-third-party": { type: "boolean" },
  "strict-tokens": { type: "boolean" },
  tokens: { type: "boolean" },
  layout: { type: "boolean" },
  a11y: { type: "boolean" },
  json: { type: "boolean" },
  out: { type: "string" },
  "fail-on": { type: "string" },
  config: { type: "string" },
  "no-config": { type: "boolean" },
  baseline: { type: "string" },
  "update-baseline": { type: "boolean" },
  "beta-token-kinds": { type: "string" },
  "beta-annotate": { type: "boolean" },
  version: { type: "boolean", short: "v" },
  help: { type: "boolean", short: "h" },
} as const;

const list = (v: string | undefined) => v?.split(",").map((s) => s.trim()).filter(Boolean);

// The installer that ships with this package's Playwright, so the browser build always matches.
function install(browser = "chromium"): number {
  if (!BROWSERS.includes(browser)) {
    console.error(`invalid browser "${browser}": expected ${BROWSERS.join(" | ")}`);
    return 2;
  }
  const playwright = dirname(createRequire(import.meta.url).resolve("playwright/package.json"));
  const { status } = spawnSync(process.execPath, [join(playwright, "cli.js"), "install", browser], {
    stdio: "inherit",
  });
  return status === 0 ? 0 : 2;
}

export async function main(argv: string[]): Promise<number> {
  let values, positionals;
  try {
    ({ values, positionals } = parseArgs({
      args: argv, allowPositionals: true, allowNegative: true, options: OPTIONS,
    }));
  } catch (err) {
    // Node appends a paragraph of advice about "--"; the first sentence names the problem.
    console.error(`${(err as Error).message.split(". ")[0]}\nrun ui-assert --help`);
    return 2;
  }

  if (values.help) {
    console.log(USAGE);
    return 0;
  }
  if (values.version) {
    console.log(VERSION);
    return 0;
  }
  if (positionals[0] === "install") return install(positionals[1]);

  // A run that couldn't happen is exit 2, so CI can tell "server down" from "UI broken".
  const fail = (message: string) => {
    console.error(message);
    if (values.json) console.log(JSON.stringify({ error: message }));
    return 2;
  };

  let config: Partial<RunOptions> = {};
  let file: string | undefined;
  try {
    // allowNegative files --no-config under config as false, not under its own name.
    if ((values.config as unknown) !== false && !values["no-config"]) ({ options: config, file } = await readConfig(values.config));
  } catch (err) {
    return fail((err as Error).message);
  }

  // URLs on the command line replace the config file's, they do not add to them.
  const [url, ...urls] = positionals.length
    ? positionals
    : [config.url, ...(config.urls ?? [])].filter((u) => u !== undefined);
  if (!url) return fail("no URL given\nrun ui-assert --help");

  const headers: Record<string, string> = {};
  for (const header of values.header ?? []) {
    const [, name, value] = /^([^:\s]+):\s*(.*)$/.exec(header) ?? [];
    if (!name) return fail(`invalid header "${header}": expected 'Name: value'`);
    headers[name] = value ?? "";
  }

  const flags = defined({
    scope: values.scope,
    viewports: list(values.viewports),
    schemes: list(values.schemes),
    themeAttr: values["theme-attr"],
    browser: values.browser as BrowserName | undefined,
    wait: values.wait,
    waitUntil: values["wait-until"] as WaitUntil | undefined,
    timeout: values.timeout === undefined ? undefined : Number(values.timeout),
    storageState: values["storage-state"],
    headers: values.header ? { ...config.headers, ...headers } : undefined,
    tokenPrefix: values["token-prefix"],
    props: list(values.props),
    ignore: list(values.ignore),
    includeThirdParty: values["include-third-party"],
    strictTokens: values["strict-tokens"],
    tokens: values.tokens,
    layout: values.layout,
    a11y: values.a11y,
    out: values.out,
    failOn: values["fail-on"] as FailOn | undefined,
    baseline: values.baseline,
    updateBaseline: values["update-baseline"],
    betaTokenKinds: list(values["beta-token-kinds"]) as TokenKind[] | undefined,
    betaAnnotate: values["beta-annotate"],
  });

  let reports;
  try {
    reports = await runAll({ ...config, ...flags, url, urls });
  } catch (err) {
    return fail(explain(err));
  }
  if (file) for (const report of reports) report.config = file;

  const passed = reports.every((r) => r.summary.passed);
  // One page prints the report itself, as it always has; several (beta) are wrapped.
  const json = reports.length === 1 ? reports[0] : { passed, reports };
  console.log(values.json ? JSON.stringify(json, null, 2) : formatAll(reports));
  return passed ? 0 : 1;
}

process.exitCode = await main(process.argv.slice(2));
