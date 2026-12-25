import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startServer } from "./server.js";

const run = promisify(execFile);
const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const OUT = "ui-assert-out-cli";

let origin: string;
let close: () => Promise<void>;

// The CLI is the built artefact, so exercise it the way a user does.
beforeAll(async () => {
  await run("yarn", ["build"], { cwd: fileURLToPath(new URL("..", import.meta.url)) });
  ({ origin, close } = await startServer());
});

afterAll(async () => {
  rmSync(OUT, { recursive: true, force: true });
  await close();
});

async function cli(args: string[], cwd?: string) {
  try {
    const { stdout, stderr } = await run("node", [CLI, ...args, "--out", OUT], { cwd });
    return { code: 0, stdout, stderr };
  } catch (err) {
    const e = err as { code?: number; stdout?: string; stderr?: string };
    return { code: e.code ?? 1, stdout: e.stdout ?? "", stderr: e.stderr ?? "" };
  }
}

describe("cli", () => {
  it("exits 1 and prints JSON for the bad fixture", async () => {
    const { code, stdout } = await cli([`${origin}/bad.html`, "--json", "--viewports", "375x812"]);
    expect(code).toBe(1);
    const report = JSON.parse(stdout);
    expect(report.summary.passed).toBe(false);
    expect(report.url).toContain("bad.html");
  });

  it("exits 0 for the good fixture", async () => {
    const { code, stdout } = await cli([`${origin}/good.html`, "--viewports", "375x812"]);
    expect(code).toBe(0);
    expect(stdout).toContain("PASS");
  });

  it("exits 0 on the bad fixture with --fail-on none", async () => {
    const { code } = await cli([
      `${origin}/bad.html`,
      "--fail-on",
      "none",
      "--viewports",
      "375x812",
    ]);
    expect(code).toBe(0);
  });

  it("reads options from a config file, with flags taking precedence", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ui-assert-"));
    const config = join(dir, "ui-assert.config.json");
    writeFileSync(
      config,
      JSON.stringify({ url: `${origin}/good.html`, viewports: ["400x600"], schemes: ["light", "dark"], a11y: false }),
    );
    const { code, stdout } = await cli(["--config", config, "--json", "--schemes", "light"]);
    rmSync(dir, { recursive: true, force: true });
    expect(code).toBe(0);
    const report = JSON.parse(stdout);
    expect(report.url).toContain("good.html");
    expect(report.matrix).toEqual({ viewports: ["400x600"], schemes: ["light"] });
    expect(report.a11y).toBeUndefined();
  });

  it("fails clearly when an explicit config file is missing", async () => {
    const { code } = await cli([`${origin}/good.html`, "--config", "/nonexistent/ui-assert.json"]);
    expect(code).toBe(2);
  });

  it("exits 2 with one line when --scope matches nothing", async () => {
    const { code, stderr } = await cli([`${origin}/good.html`, "--scope", ".nope", "--viewports", "375x812"]);
    expect(code).toBe(2);
    expect(stderr.trim()).toBe(`scope ".nope" matched nothing on ${origin}/good.html`);
  });

  it("beta: checks several URLs in one run and fails if any page fails", async () => {
    const one = ["--viewports", "375x812", "--schemes", "light"];
    const mixed = await cli([`${origin}/good.html`, `${origin}/bad.html`, ...one]);
    expect(mixed.code).toBe(1);
    expect(mixed.stdout.match(/^ui-assert http/gm)).toHaveLength(2);
    expect(mixed.stdout.trim().split("\n").at(-1)).toBe("FAIL  1 of 2 pages failed  (beta: several URLs in one run)");

    const json = await cli([`${origin}/good.html`, `${origin}/bad.html`, ...one, "--json"]);
    const parsed = JSON.parse(json.stdout);
    expect(parsed.passed).toBe(false);
    expect(parsed.reports.map((r: { url: string }) => r.url)).toEqual([`${origin}/good.html`, `${origin}/bad.html`]);

    const gone = await cli([`${origin}/good.html`, `${origin}/nope.html`, ...one]);
    expect(gone.code).toBe(2);
    expect(gone.stdout).toBe("");
    expect(gone.stderr.trim()).toBe(`${origin}/nope.html responded 404 Not Found`);
  });

  it("beta: reads urls from the config file, and URLs on the command line replace them", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ui-assert-"));
    writeFileSync(
      join(dir, "ui-assert.config.json"),
      JSON.stringify({ urls: [`${origin}/good.html`, `${origin}/bad.html`], viewports: ["375x812"], schemes: ["light"] }),
    );
    const fromConfig = await cli([], dir);
    const replaced = await cli([`${origin}/good.html`], dir);
    rmSync(dir, { recursive: true, force: true });
    expect(fromConfig.code).toBe(1);
    expect(fromConfig.stdout).toContain("FAIL  1 of 2 pages failed");
    expect(replaced.code).toBe(0);
    expect(replaced.stdout.trim().split("\n").at(-1)).toBe("PASS");
  });

  it("beta: --update-baseline writes the file and --baseline then lets only new findings fail", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ui-assert-"));
    const file = join(dir, "known.json");
    const one = ["--viewports", "375x812", "--schemes", "light"];
    const missing = await cli([`${origin}/bad.html`, ...one, "--baseline", file]);
    const noFile = await cli([`${origin}/bad.html`, ...one, "--update-baseline"]);
    const written = await cli([`${origin}/bad.html`, ...one, "--baseline", file, "--update-baseline"]);
    const again = await cli([`${origin}/bad.html`, ...one, "--baseline", file, "--json"]);
    // The file was written without the size findings, so with them on they are new.
    const more = await cli([
      `${origin}/bad.html`, ...one, "--baseline", file, "--beta-token-kinds", "space,radius", "--fail-on", "warning",
    ]);
    rmSync(dir, { recursive: true, force: true });

    expect([missing.code, missing.stderr.trim()]).toEqual([2, `could not read the baseline file ${file}; write it with --update-baseline`]);
    expect([noFile.code, noFile.stderr.trim()]).toEqual([2, "updateBaseline needs a baseline file to write"]);
    expect(written.code).toBe(0);
    expect(written.stdout).toMatch(/\nbaseline  written with \d+ findings, all left out   \(beta, /);
    expect(again.code).toBe(0);
    expect(JSON.parse(again.stdout).summary).toMatchObject({ errors: 0, warnings: 0, passed: true });
    expect(JSON.parse(again.stdout).baseline).toEqual({ file });
    expect(more.code).toBe(1);
    expect(more.stdout).toContain("hardcoded size 13px (beta)");
    expect(more.stdout).not.toContain("undefined token");
  });

  it("beta: --beta-annotate outlines the screenshots, and a bad token kind exits 2", async () => {
    const marked = await cli([`${origin}/bad.html`, "--viewports", "375x812", "--schemes", "light", "--beta-annotate"]);
    const badKind = await cli([`${origin}/bad.html`, "--beta-token-kinds", "colour"]);
    expect(marked.code).toBe(1);
    expect(marked.stdout).toContain("375x812-light.png  (beta: failing elements outlined)");
    expect([badKind.code, badKind.stderr.trim()]).toEqual([2, 'invalid token kind "colour": expected space | radius | type']);
  });

  it("lists the beta options under their own heading in --help", async () => {
    const { stdout } = await cli(["--help"]);
    const beta = stdout.slice(stdout.indexOf("Beta: off unless asked for"));
    for (const flag of ["<url> <url>", "--baseline", "--update-baseline", "--beta-token-kinds", "--beta-annotate"]) {
      expect(beta).toContain(flag);
    }
  });

  it("exits 2 with no URL", async () => {
    const { code, stdout, stderr } = await cli([]);
    expect(code).toBe(2);
    expect(stdout).toBe("");
    expect(stderr).toContain("no URL given");
  });

  it("names an unknown flag without printing the whole usage", async () => {
    const { code, stderr } = await cli(["--bogus"]);
    expect(code).toBe(2);
    expect(stderr.trim()).toBe("Unknown option '--bogus'\nrun ui-assert --help");
  });

  it("prints the version for --version and -v, and usage for -h", async () => {
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    expect((await cli(["--version"])).stdout.trim()).toBe(pkg.version);
    expect((await cli(["-v"])).stdout.trim()).toBe(pkg.version);
    expect((await cli(["-h"])).stdout).toContain("ui-assert <url> [options]");
  });

  it("exits 2 for a page that answers 404, with the error as JSON under --json", async () => {
    const { code, stdout, stderr } = await cli([`${origin}/nope.html`, "--json"]);
    expect(code).toBe(2);
    expect(JSON.parse(stdout)).toEqual({ error: `${origin}/nope.html responded 404 Not Found` });
    expect(stderr.trim()).toBe(`${origin}/nope.html responded 404 Not Found`);
  });

  it("exits 2 with one line when nothing is listening", async () => {
    const gone = await startServer();
    await gone.close();
    const { code, stderr } = await cli([`${gone.origin}/good.html`]);
    expect(code).toBe(2);
    expect(stderr.trim().split("\n")).toHaveLength(1);
    expect(stderr).toContain("nothing is listening there");
  });

  it("exits 2 for bad options before opening a browser", async () => {
    for (const args of [["--viewports", "0x0"], ["--schemes", "Dark"], ["--no-tokens", "--no-layout", "--no-a11y"], ["--header", "nocolon"], ["--timeout", "soon"]]) {
      const { code, stderr } = await cli([`${origin}/good.html`, ...args]);
      expect([args, code, stderr.trim().split("\n").length]).toEqual([args, 2, 1]);
    }
  });

  it("rejects a config file with unknown keys or wrong types", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ui-assert-"));
    const config = join(dir, "c.json");
    writeFileSync(config, JSON.stringify({ scop: "main", "fail-on": "warning" }));
    const unknown = await cli([`${origin}/good.html`, "--config", config]);
    writeFileSync(config, JSON.stringify({ viewports: "375x812" }));
    const wrongType = await cli([`${origin}/good.html`, "--config", config]);
    rmSync(dir, { recursive: true, force: true });
    expect(unknown.code).toBe(2);
    expect(unknown.stderr.trim()).toBe(`config ${config}: unknown key "scop"; unknown key "fail-on" (use "failOn")`);
    expect(wrongType.code).toBe(2);
    expect(wrongType.stderr).toContain("viewports: ");
    expect(wrongType.stderr.trim().split("\n")).toHaveLength(1);
  });

  it("lets flags turn back config booleans, names the config used, and skips it with --no-config", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ui-assert-"));
    writeFileSync(
      join(dir, "ui-assert.config.json"),
      JSON.stringify({ a11y: false, strictTokens: true, viewports: ["400x600"], schemes: ["light"] }),
    );
    const url = `${origin}/bad.html`;
    const hardcoded = (stdout: string) =>
      JSON.parse(stdout).tokens.findings.find((f: { kind: string }) => f.kind === "hardcoded").severity;
    const plain = await cli([url, "--json"], dir);
    const flipped = await cli([url, "--json", "--a11y", "--no-strict-tokens"], dir);
    const text = await cli([url], dir);
    const skipped = await cli([url, "--json", "--no-config", "--viewports", "375x812"], dir);
    rmSync(dir, { recursive: true, force: true });

    expect(JSON.parse(plain.stdout).a11y).toBeUndefined();
    expect(hardcoded(plain.stdout)).toBe("error");
    expect(JSON.parse(flipped.stdout).a11y).toBeDefined();
    expect(hardcoded(flipped.stdout)).toBe("warning");
    expect(text.stdout).toMatch(/\n  config \/.*ui-assert\.config\.json\n/);
    expect(JSON.parse(skipped.stdout).config).toBeUndefined();
    expect(JSON.parse(skipped.stdout).a11y).toBeDefined();
  });

  it("sends --header and --storage-state to the page", async () => {
    const refused = await cli([`${origin}/auth`, "--viewports", "375x812", "--schemes", "light"]);
    const allowed = await cli([
      `${origin}/auth`, "--viewports", "375x812", "--schemes", "light", "--header", "x-test-auth: yes",
    ]);
    expect(refused.code).toBe(2);
    expect(refused.stderr).toContain("responded 401");
    expect(allowed.code).toBe(0);
  });

  it("refuses to install a browser it does not know", async () => {
    const { code, stderr } = await cli(["install", "netscape"]);
    expect(code).toBe(2);
    expect(stderr).toContain('invalid browser "netscape"');
  });

  it("prints usage for --help", async () => {
    const { code, stdout } = await cli(["--help"]);
    expect(code).toBe(0);
    expect(stdout).toContain("ui-assert <url> [options]");
  });
});
