import type { ToolCallEvent } from "@earendil-works/pi-coding-agent";
import picomatch from "picomatch";
import { Type } from "typebox";
import { Check } from "typebox/value";
import { CommandError, snippetsOf } from "./commands.ts";
import { normalizePath } from "./paths.ts";
import {
  type Decision,
  DECISION_GROUPS,
  defaultDecisionOf,
  type PathPatterns,
  type Policy,
  type Rule,
  type Settings,
  SettingsError,
  type ToolEntry,
} from "./settings.ts";
import { BUILTIN_TOOLS } from "./tools.ts";

const CallInput = Type.Record(Type.String(), Type.Unknown());

/** What the walk over the three decision groups found for one tool call. */
export interface DecisionWalk {
  decision: Decision;
  /** The declared argument the call named nowhere, if any. */
  missingArgument?: string;
  /** Absent when the default decision or a built-in deny decided the call. */
  rule?: Rule;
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

/** The normalized form of one path pattern, which the load step computed. */
function pathPattern(pattern: string, pathPatterns: PathPatterns): string {
  const normalized = pathPatterns.get(pattern);
  if (normalized === undefined) {
    throw new SettingsError(`the pattern "${pattern}" did not normalize at load`);
  }
  return normalized;
}

/**
 * A tool field is a regex, anchored so that `read|grep` covers those two tools
 * and nothing else. An uncompilable regex throws, and the handler turns a
 * throw into a block.
 */
function toolMatches(rule: Rule, toolName: string): boolean {
  let tool: RegExp;
  try {
    tool = new RegExp(`^(?:${rule.tool})$`);
  } catch (error) {
    const cause = error instanceof Error ? error.message : String(error);
    throw new SettingsError(`the tool regex "${rule.tool}" does not compile: ${cause}`);
  }
  return tool.test(toolName);
}

/**
 * Every rule tool regex that names no tool in scope. Such a rule decides no
 * call, so a typo in it would pass unseen without a word at session start.
 */
export function unmatchedToolRegexes(settings: Settings): string[] {
  const inScope = [...BUILTIN_TOOLS.keys(), ...Object.keys(settings.tools ?? {})];
  const unmatched = new Set<string>();
  for (const group of DECISION_GROUPS) {
    for (const rule of settings.rules?.[group] ?? []) {
      if (!inScope.some((toolName) => toolMatches(rule, toolName))) unmatched.add(rule.tool);
    }
  }
  return [...unmatched];
}

/** One rule of a group, paired with the operator test its pattern compiles to. */
interface CompiledRule {
  rule: Rule;
  matches: (value: string) => boolean;
}

/** The match this group reached. Both fields ride into the decision walk. */
type GroupMatch = Pick<DecisionWalk, "rule" | "matchedOn">;

function compile(
  pattern: string,
  operator: ToolEntry["operator"],
  pathPatterns: PathPatterns,
): CompiledRule["matches"] {
  const resolved = operator === "path" ? pathPattern(pattern, pathPatterns) : pattern;

  // The standard glob skips a segment that starts with a dot, so `dot` is on
  // and a deny on the project catches `.env`. The `bash` option demotes the
  // slash to an ordinary character, which a command line needs and a path does
  // not. A pattern stays anchored either way, so `ls *` misses `lsof`.
  const compiled = picomatch(resolved, { dot: true, bash: operator === "command" });

  // picomatch takes a second argument that switches its return to an object,
  // and an array method would pass the index there. So one argument only.
  return (value) => compiled(value);
}

/**
 * The deny group and the ask group match when any value matches one rule. The
 * first such rule wins, so its message names the cause.
 */
function matchAnyValue(
  group: readonly CompiledRule[],
  values: readonly string[],
): GroupMatch | undefined {
  for (const { rule, matches } of group) {
    const matchedOn = values.find((value) => matches(value));
    if (matchedOn !== undefined) return { rule, matchedOn };
  }
  return undefined;
}

/**
 * The allow group needs every value covered by some rule of the group, so an
 * allowed command cannot carry a second one. A call that yields no value
 * satisfies nothing, so it falls through to the default decision.
 */
function matchEveryValue(
  group: readonly CompiledRule[],
  values: readonly string[],
): GroupMatch | undefined {
  let justification: GroupMatch | undefined;
  for (const value of values) {
    const covering = group.find(({ matches }) => matches(value));
    if (covering === undefined) return undefined;
    justification ??= { rule: covering.rule, matchedOn: value };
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
  const { settings } = policy;
  const fallback: DecisionWalk = { decision: defaultDecisionOf(settings) };

  // A built-in entry wins over a file entry, so a file can neither remove a
  // built-in tool from scope nor soften the operator that checks it.
  const entry = BUILTIN_TOOLS.get(toolName) ?? settings.tools?.[toolName];
  if (entry === undefined) return fallback;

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
    const inScope = (settings.rules?.[decision] ?? []).filter((rule) =>
      toolMatches(rule, toolName),
    );

    // A rule with no pattern switches the whole tool on or off, so it needs no
    // value from the call, and it covers every value of the allow quantifier.
    const open = inScope.find((rule) => rule.pattern === undefined);
    if (open !== undefined) return { decision, rule: open, ...missing };

    const group = inScope.flatMap((rule) =>
      rule.pattern === undefined
        ? []
        : [{ rule, matches: compile(rule.pattern, entry.operator, policy.pathPatterns) }],
    );
    const matched =
      decision === "allow" ? matchEveryValue(group, values) : matchAnyValue(group, values);
    if (matched !== undefined) return { decision, ...matched, ...missing };
  }
  return { ...fallback, ...missing };
}
