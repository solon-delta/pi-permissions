import type { ToolCallEvent } from "@earendil-works/pi-coding-agent";
import picomatch from "picomatch";
import { Type } from "typebox";
import { Check } from "typebox/value";
import {
  type Decision,
  defaultDecisionOf,
  type Rule,
  type Settings,
  SettingsError,
} from "./settings.ts";
import { normalizePath, normalizePattern } from "./paths.ts";
import { BUILTIN_TOOLS } from "./tools.ts";

/** The decision words in strictness order. A match stops the walk. */
const DECISIONS = ["deny", "ask", "allow"] as const;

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

function matches(
  rule: Rule,
  toolName: string,
  operator: string,
  subject: string | undefined,
  cwd: string,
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
  if (subject === undefined) return false;

  // A path rule holds a path pattern, which normalizes the same way the value
  // did. So `**/.env` covers the project, and `~/.ssh/**` covers the home
  // directory.
  const pattern = operator === "path" ? normalizePattern(rule.pattern, cwd) : rule.pattern;

  // The standard matcher skips a segment that starts with a dot, so `dot` is
  // on and a deny on the project catches `.env`. The `bash` option stays off,
  // so a slash stays a separator and `*` covers one segment only.
  return picomatch(pattern, { dot: true })(subject);
}

/**
 * Walk the three rule blocks for one tool call. A tool with no entry and an
 * unmatched call take the default decision, which is ask unless the file sets
 * another word. A pattern rule misses a call whose argument is absent or holds
 * no string. A path rule resolves a relative value against the working
 * directory.
 */
export function decide(
  settings: Settings,
  toolName: string,
  input: ToolCallEvent["input"],
  cwd: string,
): Verdict {
  const fallback: Verdict = { decision: defaultDecisionOf(settings) };

  // A built-in entry wins over a file entry, so a file can neither remove a
  // built-in tool from scope nor soften the operator that checks it.
  const entry = BUILTIN_TOOLS.get(toolName) ?? settings.tools?.[toolName];
  if (entry === undefined) return fallback;

  // The value normalizes once per call, not once per rule. A path value
  // normalizes with no disk access, so no symlink is walked.
  const value = stringArgument(input, entry.arg);
  const subject =
    entry.operator === "path" && value !== undefined ? normalizePath(value, cwd) : value;

  for (const decision of DECISIONS) {
    for (const rule of settings.rules?.[decision] ?? []) {
      if (matches(rule, toolName, entry.operator, subject, cwd)) {
        return { decision, rule, matchedOn: rule.pattern === undefined ? undefined : subject };
      }
    }
  }
  return fallback;
}
