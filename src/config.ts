import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { CONFIG } from "./options.js";
import type { RunOptions } from "./types.js";

export const DEFAULT_CONFIG = "ui-assert.config.json";

// Explicit options win over the config file, but an unset one must not erase a config value.
export const defined = <T extends object>(o: T): Partial<T> =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;

const camel = (key: string) => key.replace(/-(\w)/g, (_, c: string) => c.toUpperCase());

/** The config file's options and the file they came from; no file when the default one is absent. */
export async function readConfig(
  path?: string,
): Promise<{ file?: string; options: Partial<RunOptions> }> {
  const name = path ?? DEFAULT_CONFIG;
  let config: unknown;
  try {
    config = JSON.parse(await readFile(name, "utf8"));
  } catch (err) {
    // Only the implicit default may be missing; an explicit path must exist.
    if (!path && (err as NodeJS.ErrnoException).code === "ENOENT") return { options: {} };
    throw new Error(`could not read config ${name}: ${(err as Error).message}`);
  }
  if (!config || typeof config !== "object" || Array.isArray(config)) {
    throw new Error(`config ${name} must be a JSON object`);
  }
  const parsed = CONFIG.safeParse(config);
  if (!parsed.success) {
    const problems = parsed.error.issues.flatMap((issue) =>
      issue.code === "unrecognized_keys"
        ? issue.keys.map((key) => {
            const hint = camel(key) in CONFIG.shape && camel(key) !== key ? ` (use "${camel(key)}")` : "";
            return `unknown key "${key}"${hint}`;
          })
        : [`${issue.path.join(".")}: ${issue.message}`],
    );
    throw new Error(`config ${name}: ${problems.join("; ")}`);
  }
  return { file: resolve(name), options: parsed.data };
}

/** Options from ui-assert.config.json in the working directory, or from the given file. */
export const loadConfig = async (path?: string): Promise<Partial<RunOptions>> =>
  (await readConfig(path)).options;
