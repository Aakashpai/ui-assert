import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startServer } from "./server.js";

const exec = promisify(execFile);
const SERVER = fileURLToPath(new URL("../dist/mcp.js", import.meta.url));
const OUT = "ui-assert-out-mcp";

let origin: string;
let close: () => Promise<void>;
let client: Client;

// The server is the built artefact, spawned over stdio the way a host does it.
beforeAll(async () => {
  await exec("yarn", ["build"], { cwd: fileURLToPath(new URL("..", import.meta.url)) });
  ({ origin, close } = await startServer());
  client = new Client({ name: "ui-assert-test", version: "0.0.0" });
  await client.connect(new StdioClientTransport({ command: "node", args: [SERVER] }));
});

afterAll(async () => {
  await client.close();
  rmSync(OUT, { recursive: true, force: true });
  await close();
});

async function callText(url: string, extra: Record<string, unknown> = {}, via = client) {
  const result = await via.callTool({
    name: "ui_assert",
    arguments: { url, out: OUT, viewports: ["375x812"], ...extra },
  });
  const content = result.content as { type: string; text: string }[];
  return { isError: result.isError, text: content.map((c) => c.text).join("\n") };
}

describe("mcp server", () => {
  it("lists ui_assert with url required", async () => {
    const { tools } = await client.listTools();
    const tool = tools.find((t) => t.name === "ui_assert");
    expect(tool).toBeDefined();
    expect(tool!.description).toBeTruthy();
    expect(tool!.inputSchema.required).toContain("url");
    expect(Object.keys(tool!.inputSchema.properties ?? {})).toContain("viewports");
  });

  it("returns PASS for the good fixture", async () => {
    const { isError, text } = await callText(`${origin}/good.html`);
    expect(isError).toBeFalsy();
    expect(text).toContain("PASS");
  });

  // A FAIL verdict is a successful call, not a tool error.
  it("returns FAIL with the findings for the bad fixture", async () => {
    const { isError, text } = await callText(`${origin}/bad.html`);
    expect(isError).toBeFalsy();
    expect(text).toContain("FAIL");
    expect(text).toContain("undefined token");
  });

  it("returns the JSON report when asked", async () => {
    const result = await client.callTool({
      name: "ui_assert",
      arguments: { url: `${origin}/good.html`, out: OUT, viewports: ["375x812"], format: "json" },
    });
    const [first] = result.content as { text: string }[];
    expect(JSON.parse(first!.text).summary.passed).toBe(true);
  });

  it("returns compact JSON", async () => {
    const { text } = await callText(`${origin}/good.html`, { format: "json" });
    expect(text).not.toContain("\n");
    expect(JSON.parse(text).version).toBeTruthy();
  });

  it("marks the tool as safe to repeat", async () => {
    const { tools } = await client.listTools();
    expect(tools[0]!.annotations).toEqual({ idempotentHint: true });
  });

  it("accepts a number for wait and lists the allowed schemes", async () => {
    const { isError, text } = await callText(`${origin}/good.html`, { wait: 50, schemes: ["no-preference"] });
    expect(isError).toBeFalsy();
    expect(text).toContain("PASS");
  });

  it("refuses a misspelt argument by name", async () => {
    const { isError, text } = await callText(`${origin}/good.html`, { viewport: "375x812" });
    expect(isError).toBe(true);
    expect(text).toContain('"viewport"');
  });

  it("returns an error with the status for a 404", async () => {
    const { isError, text } = await callText(`${origin}/nope.html`);
    expect(isError).toBe(true);
    expect(text).toBe(`${origin}/nope.html responded 404 Not Found`);
  });

  it("returns a one-line error for a scope that matches nothing", async () => {
    const { isError, text } = await callText(`${origin}/good.html`, { scope: "#does-not-exist" });
    expect(isError).toBe(true);
    expect(text).toBe(`scope "#does-not-exist" matched nothing on ${origin}/good.html`);
  });

  it("labels every beta argument as beta", async () => {
    const { tools } = await client.listTools();
    const props = tools[0]!.inputSchema.properties as Record<string, { description: string }>;
    for (const key of ["urls", "baseline", "updateBaseline", "betaTokenKinds", "betaAnnotate", "screenshots"]) {
      expect([key, props[key]?.description.startsWith("beta: ")]).toEqual([key, true]);
    }
  });

  it("beta: returns text only by default and at most two outlined screenshots when asked", async () => {
    const args = { url: `${origin}/bad.html`, out: OUT, viewports: ["375x812", "768x1024"] };
    const plain = await client.callTool({ name: "ui_assert", arguments: args });
    const shown = await client.callTool({ name: "ui_assert", arguments: { ...args, screenshots: true } });
    const blocks = shown.content as { type: string; text?: string; mimeType?: string; data?: string }[];

    expect((plain.content as { type: string }[]).map((c) => c.type)).toEqual(["text"]);
    expect(blocks.map((c) => c.type)).toEqual(["text", "text", "image", "image"]);
    expect(blocks[0]!.text).toContain("(beta: failing elements outlined)");
    expect(blocks[1]!.text).toBe("screenshots (beta): 2 of 4, failing elements outlined");
    expect(blocks[2]!.mimeType).toBe("image/png");
    // Base64 of the PNG signature.
    expect(blocks[2]!.data!.startsWith("iVBORw0KGgo")).toBe(true);
  });

  it("beta: checks urls after url, with one verdict for all", async () => {
    const { text } = await callText(`${origin}/good.html`, { urls: [`${origin}/bad.html`], schemes: ["light"] });
    expect(text.match(/^ui-assert http/gm)).toHaveLength(2);
    expect(text.split("\n").at(-1)).toBe("FAIL  1 of 2 pages failed  (beta: several URLs in one run)");
    const json = await callText(`${origin}/good.html`, { urls: [`${origin}/bad.html`], schemes: ["light"], format: "json" });
    expect(JSON.parse(json.text).reports).toHaveLength(2);
  });

  it("beta: takes a baseline file and the size kinds", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ui-assert-"));
    const baseline = join(dir, "known.json");
    const one = { schemes: ["light"], baseline };
    const written = await callText(`${origin}/bad.html`, { ...one, updateBaseline: true });
    const more = await callText(`${origin}/bad.html`, { ...one, betaTokenKinds: ["radius"], failOn: "warning" });
    rmSync(dir, { recursive: true, force: true });
    expect(written.text).toMatch(/baseline  written with \d+ findings/);
    expect(written.text.split("\n").at(-1)).toBe("PASS");
    expect(more.text).toContain("hardcoded size 7px (beta)");
    expect(more.text).toMatch(/FAIL  0 errors, \d+ warnings?  \(fail-on warning\)$/);
  });

  it("applies the config file in its working directory, and arguments win", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ui-assert-"));
    writeFileSync(join(dir, "ui-assert.config.json"), JSON.stringify({ failOn: "none", schemes: ["light"] }));
    const inDir = new Client({ name: "ui-assert-test", version: "0.0.0" });
    await inDir.connect(new StdioClientTransport({ command: "node", args: [SERVER], cwd: dir }));
    const fromConfig = await callText(`${origin}/bad.html`, { out: join(dir, "out") }, inDir);
    const overridden = await callText(`${origin}/bad.html`, { out: join(dir, "out"), failOn: "error" }, inDir);
    await inDir.close();
    rmSync(dir, { recursive: true, force: true });

    expect(fromConfig.text).toContain("1 viewport x light ");
    expect(fromConfig.text).toContain(`  config ${join(dir, "ui-assert.config.json")}`);
    expect(fromConfig.text).toMatch(/PASS  \d+ errors, \d+ warnings  \(fail-on none\)$/);
    expect(overridden.text).toMatch(/FAIL  \d+ errors, \d+ warnings$/);
  });
});
