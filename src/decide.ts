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
  value: string | undefined,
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
  if (operator !== "glob") {
    throw new SettingsError(`the "${operator}" operator is not implemented yet`);
  }
  if (value === undefined) return false;
  // The standard matcher skips a segment that starts with a dot, so `dot` is on.
  return picomatch(rule.pattern, { dot: true })(value);
}

/**
 * Walk the three rule blocks for one tool call. A tool with no entry and an
 * unmatched call take the default decision, which is ask unless the file sets
 * another word. A pattern rule misses a call whose argument is absent or holds
 * no string.
 */
export function decide(
  settings: Settings,
  toolName: string,
  input: ToolCallEvent["input"],
): Verdict {
  const fallback: Verdict = { decision: defaultDecisionOf(settings) };

  const entry = settings.tools?.[toolName];
  if (entry === undefined) return fallback;

  const value = stringArgument(input, entry.arg);

  for (const decision of DECISIONS) {
    for (const rule of settings.rules?.[decision] ?? []) {
      if (matches(rule, toolName, entry.operator, value)) {
        return { decision, rule, matchedOn: rule.pattern === undefined ? undefined : value };
      }
    }
  }
  return fallback;
}
