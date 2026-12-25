import { readFile } from "node:fs/promises";
import type { RunOptions } from "./types.js";

export const DEFAULT_CONFIG = "ui-assert.config.json";

// Explicit options win over the config file, but an unset one must not erase a config value.
export const defined = <T extends object>(o: T): Partial<T> =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;

export async function loadConfig(path?: string): Promise<Partial<RunOptions>> {
  let config: unknown;
  try {
    config = JSON.parse(await readFile(path ?? DEFAULT_CONFIG, "utf8"));
  } catch (err) {
    // Only the implicit default may be missing; an explicit path must exist.
    if (!path && (err as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw new Error(`could not read config ${path ?? DEFAULT_CONFIG}: ${(err as Error).message}`);
  }
  if (!config || typeof config !== "object" || Array.isArray(config)) {
    throw new Error(`config ${path ?? DEFAULT_CONFIG} must be a JSON object`);
  }
  return config as Partial<RunOptions>;
}
