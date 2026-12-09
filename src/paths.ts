import { homedir } from "node:os";
import { join, resolve } from "node:path";

/**
 * Normalize a path with no disk access. A leading `~` becomes the home
 * directory, a relative path gets the working directory, and `..` collapses.
 * The result is lexical, so this reads no directory and walks no symlink.
 */
export function normalizePath(value: string, cwd: string): string {
  const expanded =
    value === "~" || value.startsWith("~/") ? join(homedir(), value.slice(1)) : value;
  return resolve(cwd, expanded);
}
