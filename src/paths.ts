import { homedir } from "node:os";
import { join, resolve } from "node:path";

/** A path pattern normalizes once per working directory, not once per call. */
const normalized = new Map<string, string>();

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

/** The normalized form of one rule's pattern, computed once and kept. */
export function normalizePattern(pattern: string, cwd: string): string {
  // No path holds a NUL byte, so this key never joins two different pairs.
  const key = `${cwd}\0${pattern}`;
  let result = normalized.get(key);
  if (result === undefined) {
    result = normalizePath(pattern, cwd);
    normalized.set(key, result);
  }
  return result;
}
