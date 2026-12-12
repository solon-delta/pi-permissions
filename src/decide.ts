import type { ToolCallEvent } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { Check } from "typebox/value";
import { CommandError, snippetsOf } from "./commands.ts";
import { normalizePath } from "./paths.ts";
import type { CompiledRule, Policy } from "./policy.ts";
import { type Decision, DECISION_GROUPS, type Rule, type ToolEntry } from "./settings.ts";

const CallInput = Type.Record(Type.String(), Type.Unknown());

/** What the walk over the three decision groups found for one tool call. */
export interface DecisionWalk {
  decision: Decision;
  /** The declared argument the call named nowhere, if any. */
  missingArgument?: string;
  /** Absent when the default decision or a built-in deny decided the call. */
  rule?: Rule;
  /** The file the rule came from, absent whenever the rule is absent. */
  ruleSource?: "user" | "project";
  /** The value the rule matched, absent when the rule carries no pattern. */
  matchedOn?: string;
  /** The reason a built-in deny gives. A rule carries its own message. */
  message?: string;
}

/** The declared argument of one call, read as a string. */
interface Argument {
  /** The string the call supplied, absent when it supplied no string. */
  value?: string;
  /**
   * Whether the call named the argument at all. A present non-string value
   * matches no rule, and the human has no tools entry to correct for it, so
   * only an absent key warns.
   */
  missing: boolean;
}

function stringArgument(input: ToolCallEvent["input"], arg: string): Argument {
  const values: unknown = input;
  if (!Check(CallInput, values) || !(arg in values)) return { missing: true };
  const value = values[arg];
  return Check(Type.String(), value) ? { value, missing: false } : { missing: false };
}

/** The match this group reached. Every field rides into the decision walk. */
type GroupMatch = Pick<DecisionWalk, "rule" | "ruleSource" | "matchedOn">;

/**
 * The deny group and the ask group match when any value matches one rule. The
 * first such rule wins, so its message names the cause. An open rule tests no
 * value, so the walk already answered for it and this pass skips it.
 */
function matchAnyValue(
  group: readonly CompiledRule[],
  values: readonly string[],
): GroupMatch | undefined {
  for (const { rule, source, matches } of group) {
    if (matches === undefined) continue;
    const matchedOn = values.find((value) => matches(value));
    if (matchedOn !== undefined) return { rule, ruleSource: source, matchedOn };
  }
  return undefined;
}

/**
 * The allow group needs every value covered by some rule of the group, so an
 * allowed command cannot carry a second one. A call that yields no value
 * satisfies nothing, so it falls through to the default decision. An open rule
 * tests no value, so the walk already answered for it and this pass skips it.
 */
function matchEveryValue(
  group: readonly CompiledRule[],
  values: readonly string[],
): GroupMatch | undefined {
  let justification: GroupMatch | undefined;
  for (const value of values) {
    const covering = group.find(({ matches }) => matches?.(value) === true);
    if (covering === undefined) return undefined;
    justification ??= { rule: covering.rule, ruleSource: covering.source, matchedOn: value };
  }
  return justification;
}

/**
 * The values of one call that the rules test. A path value normalizes once per
 * call, so `./.env` and `src/../.env` reach one rule. It normalizes with no
 * disk access, so no symlink is walked. A command value decomposes into one
 * snippet per command and per redirect.
 */
async function valuesOf(
  entry: ToolEntry,
  argument: string | undefined,
  cwd: string,
): Promise<string[]> {
  if (argument === undefined) return [];
  if (entry.operator === "path") return [normalizePath(argument, cwd)];
  if (entry.operator === "command") return snippetsOf(argument);
  return [argument];
}

/**
 * Walk the three decision groups for one tool call. A tool with no entry and
 * an unmatched call take the default decision, which is ask unless the file
 * sets another word. A pattern rule misses a call whose argument is absent or
 * holds no string.
 */
export async function decide(
  policy: Policy,
  toolName: string,
  input: ToolCallEvent["input"],
): Promise<DecisionWalk> {
  const fallback: DecisionWalk = { decision: policy.defaultDecision };

  // A tool with no entry is out of scope, and the policy holds one entry per
  // tool in scope, with every rule that covers it already compiled.
  const tool = policy.tools.get(toolName);
  if (tool === undefined) return fallback;
  const entry = tool.entry;

  // A call in scope that supplies no string there yields no value, so every
  // pattern rule misses it. A call that names the argument nowhere points at a
  // wrong tool entry, which only the human can correct, so the decision walk
  // carries the name onward.
  const argument = stringArgument(input, entry.arg);
  const missing: Pick<DecisionWalk, "missingArgument"> = {};
  if (argument.missing) missing.missingArgument = entry.arg;

  let values: string[];
  try {
    values = await valuesOf(entry, argument.value, policy.cwd);
  } catch (error) {
    // A built-in deny runs before any rule, so no rule and no setting switches
    // it off. It is a refusal, not a fault, so the loop keeps running.
    if (error instanceof CommandError) return { decision: "deny", message: error.message };
    throw error;
  }

  for (const decision of DECISION_GROUPS) {
    const group = tool[decision];

    // A rule with no pattern switches the whole tool on or off, so it needs no
    // value from the call, and it covers every value of the allow quantifier.
    const open = group.find(({ matches }) => matches === undefined);
    if (open !== undefined) {
      return { decision, rule: open.rule, ruleSource: open.source, ...missing };
    }

    const matched =
      decision === "allow" ? matchEveryValue(group, values) : matchAnyValue(group, values);
    if (matched !== undefined) return { decision, ...matched, ...missing };
  }
  return { ...fallback, ...missing };
}
