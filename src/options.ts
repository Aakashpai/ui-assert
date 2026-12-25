import { z } from "zod";

// One shape for the config file and the MCP tool input, so both accept the same options.
export const OPTIONS = {
  scope: z
    .string()
    .optional()
    .describe("restrict tokens + layout checks to a subtree (default: body)"),
  viewports: z
    .array(z.string().regex(/^\d+x\d+$/, "expected WxH, e.g. 1280x800"))
    .optional()
    .describe('viewports as WxH, e.g. ["375x812","1280x800"] (default 375x812,768x1024,1280x800)'),
  schemes: z
    .array(z.enum(["light", "dark", "no-preference"]))
    .optional()
    .describe("colour schemes: light, dark, no-preference (default light,dark)"),
  themeAttr: z
    .string()
    .optional()
    .describe("also set this attribute on <html> to the scheme name"),
  browser: z
    .enum(["chromium", "firefox", "webkit"])
    .optional()
    .describe("chromium (default) | firefox | webkit"),
  wait: z
    .union([z.string(), z.number()])
    .optional()
    .describe("after load, wait for a selector or extra ms (default 250)"),
  waitUntil: z
    .enum(["load", "domcontentloaded", "networkidle"])
    .optional()
    .describe("when the page counts as loaded (default networkidle; a page that never goes quiet is checked anyway)"),
  timeout: z
    .number()
    .positive()
    .optional()
    .describe("limit in ms for the load, the quiet network and the wait selector (default 30000 for the load, 10000 for the others)"),
  storageState: z
    .string()
    .optional()
    .describe("path to a Playwright storage state file (cookies, localStorage) for logged-in pages"),
  headers: z
    .record(z.string(), z.string())
    .optional()
    .describe('extra HTTP headers sent with every request, e.g. {"Authorization": "Bearer ..."}'),
  tokenPrefix: z
    .string()
    .optional()
    .describe("only custom properties with this prefix count as tokens, e.g. --ds-"),
  props: z.array(z.string()).optional().describe("CSS properties the tokens check inspects"),
  ignore: z.array(z.string()).optional().describe("selectors skipped in all checks"),
  includeThirdParty: z
    .boolean()
    .optional()
    .describe("also inspect node_modules stylesheets"),
  strictTokens: z
    .boolean()
    .optional()
    .describe("hardcoded colours are errors instead of warnings"),
  tokens: z.boolean().optional().describe("run the tokens check (default true)"),
  layout: z.boolean().optional().describe("run the layout check (default true)"),
  a11y: z.boolean().optional().describe("run the axe check (default true)"),
  failOn: z
    .enum(["error", "warning", "none"])
    .optional()
    .describe("what counts as a failure (default error)"),
  out: z
    .string()
    .optional()
    .describe("directory for failing-cell screenshots (default ./ui-assert-out)"),
};

export const CONFIG = z.strictObject({ url: z.string().optional(), ...OPTIONS });
