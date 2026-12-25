#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { defined, readConfig } from "./config.js";
import { OPTIONS } from "./options.js";
import { formatAll } from "./report.js";
import { VERSION, explain, runAll } from "./run.js";

const DESCRIPTION = `Render a URL in a real browser and get a compact verdict on design tokens, layout and accessibility.

Use it after changing UI and before claiming the work is done: it catches colours that bypass your tokens, tokens referenced but never defined, overflow and clipping at each viewport, tap targets under 24x24, and axe violations. A FAIL lists what is wrong and where, so it can be fixed without a screenshot.

The page must already be served (a dev server, a preview build, a Storybook iframe URL). A default run is 3 viewports x 2 colour schemes and takes several seconds; while iterating pass one viewport and a scope, and run the full matrix once at the end. Check that the first lines of the result show the page you meant: a redirect, for example to a login page, is named there. Pass ignore selectors for dev-only overlays. Screenshots of failing cells are written to out. Options in ui-assert.config.json in the working directory apply too; arguments passed here win.`;

// Strict, so a misspelt argument is an error naming the key instead of a run with defaults.
const INPUT = z.strictObject({
  url: z.string().describe("URL of a page that is already being served"),
  ...OPTIONS,
  format: z
    .enum(["text", "json"])
    .optional()
    .describe("text verdict (default) or the full JSON report, which is several times larger"),
  screenshots: z
    .boolean()
    .optional()
    .describe("beta: also return up to two failing-cell screenshots as images, with the failing elements outlined; images cost far more context than the text"),
});

const server = new McpServer({ name: "ui-assert", version: VERSION });

server.registerTool(
  "ui_assert",
  {
    title: "Check a page in a browser",
    description: DESCRIPTION,
    inputSchema: INPUT,
    annotations: { idempotentHint: true },
  },
  async ({ format, url, urls, screenshots, ...options }) => {
    try {
      // Read per call, so the agent checks with the same options the CLI and CI use.
      const config = await readConfig();
      const reports = await runAll({
        ...config.options,
        ...defined(options),
        ...(screenshots ? { betaAnnotate: true } : {}),
        url,
        // The pages asked for here, not the config file's list.
        urls: urls ?? [],
      });
      if (config.file) for (const report of reports) report.config = config.file;
      const json = reports.length === 1
        ? reports[0]
        : { passed: reports.every((r) => r.summary.passed), reports };
      const text = format === "json" ? JSON.stringify(json) : formatAll(reports);

      const shots = screenshots
        ? reports.flatMap((r) => r.layout?.cells.flatMap((c) => (c.screenshot ? [c.screenshot] : [])) ?? [])
        : [];
      const images = await Promise.all(
        shots.slice(0, 2).map(async (path) => ({
          type: "image" as const,
          data: (await readFile(path)).toString("base64"),
          mimeType: "image/png",
        })),
      );
      const label = images.length
        ? [{ type: "text" as const, text: `screenshots (beta): ${images.length} of ${shots.length}, failing elements outlined` }]
        : [];
      // A FAIL verdict is a successful call: the tool answered the question.
      return { content: [{ type: "text" as const, text }, ...label, ...images] };
    } catch (err) {
      return { isError: true, content: [{ type: "text" as const, text: explain(err) }] };
    }
  },
);

await server.connect(new StdioServerTransport());
