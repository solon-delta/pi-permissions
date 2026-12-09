import type { ToolCallEvent } from "@earendil-works/pi-coding-agent";
import picomatch from "picomatch";
import { Type } from "typebox";
import { Check } from "typebox/value";
import { normalizePath } from "./paths.ts";
import {
  type Decision,
  DECISION_GROUPS,
  defaultDecisionOf,
  type PathPatterns,
  type Rule,
  type Settings,
  SettingsError,
  type ToolEntry,
} from "./settings.ts";
import { BUILTIN_TOOLS } from "./tools.ts";

const CallInput = Type.Record(Type.String(), Type.Unknown());

export interface Verdict {
  decision: Decision;
  /** Absent when the default decision decided the call. */
  rule?: Rule;
  /** The value the rule matched, absent when the rule carries no pattern. */
  matchedOn?: string;
}

function stringArgument(input: ToolCallEvent["input"], arg: string): string | undefined {
  const values: unknown = input;
  if (!Check(CallInput, values)) return undefined;
  const value = values[arg];
  return Check(Type.String(), value) ? value : undefined;
}

/** The normalized form of one path pattern, which the load step computed. */
function pathPattern(pattern: string, pathPatterns: PathPatterns): string {
  const normalized = pathPatterns.get(pattern);
  if (normalized === undefined) {
    throw new SettingsError(`the pattern "${pattern}" did not normalize at load`);
  }
  return normalized;
}

function matches(
  rule: Rule,
  toolName: string,
  operator: ToolEntry["operator"],
  value: string | undefined,
  pathPatterns: PathPatterns,
): boolean {
  // A tool field is a regex, anchored so that `read|grep` covers those two
  // tools and nothing else. An uncompilable regex throws, and the handler
  // turns a throw into a block.
  let tool: RegExp;
  try {
    tool = new RegExp(`^(?:${rule.tool})$`);
  } catch (error) {
    const cause = error instanceof Error ? error.message : String(error);
    throw new SettingsError(`the tool regex "${rule.tool}" does not compile: ${cause}`);
  }
  if (!tool.test(toolName)) return false;

  // A rule with no pattern switches the whole tool on or off, so it needs no
  // value from the call.
  if (rule.pattern === undefined) return true;
  if (operator === "command") {
    throw new SettingsError(`the "${operator}" operator is not implemented yet`);
  }
  if (value === undefined) return false;

  const pattern = operator === "path" ? pathPattern(rule.pattern, pathPatterns) : rule.pattern;

  // The standard matcher skips a segment that starts with a dot, so `dot` is
  // on and a deny on the project catches `.env`. The `bash` option stays off,
  // so a slash stays a separator and `*` covers one segment only.
  return picomatch(pattern, { dot: true })(value);
}

/**
 * Walk the three decision groups for one tool call. A tool with no entry and
 * an unmatched call take the default decision, which is ask unless the file
 * sets another word. A pattern rule misses a call whose argument is absent or
 * holds no string. A path rule resolves a relative value against the working
 * directory.
 */
export function decide(
  settings: Settings,
  pathPatterns: PathPatterns,
  toolName: string,
  input: ToolCallEvent["input"],
  cwd: string,
): Verdict {
  const fallback: Verdict = { decision: defaultDecisionOf(settings) };

  // A built-in entry wins over a file entry, so a file can neither remove a
  // built-in tool from scope nor soften the operator that checks it.
  const entry = BUILTIN_TOOLS.get(toolName) ?? settings.tools?.[toolName];
  if (entry === undefined) return fallback;

  // A path value normalizes once per call, so `./.env` and `src/../.env` reach
  // one rule. It normalizes with no disk access, so no symlink is walked.
  const argument = stringArgument(input, entry.arg);
  const value =
    entry.operator === "path" && argument !== undefined ? normalizePath(argument, cwd) : argument;

  for (const decision of DECISION_GROUPS) {
    for (const rule of settings.rules?.[decision] ?? []) {
      if (matches(rule, toolName, entry.operator, value, pathPatterns)) {
        return { decision, rule, matchedOn: rule.pattern === undefined ? undefined : value };
      }
    }
  }
  return fallback;
}
