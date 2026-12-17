import type { ToolCallEvent } from "@earendil-works/pi-coding-agent";
import picomatch from "picomatch";
import { Type } from "typebox";
import { Check } from "typebox/value";
import { CommandError, snippetsOf } from "./commands.ts";
import { containsPath, normalizePath } from "./paths.ts";
import {
  type Decision,
  DECISION_GROUPS,
  mergeSettings,
  type Rule,
  type Settings,
  SettingsError,
  type ToolEntry,
  type Verbosity,
} from "./settings.ts";
import { BUILTIN_TOOLS } from "./tools.ts";

const CallInput = Type.Record(Type.String(), Type.Unknown());

/** One rule of a decision group, with the test its pattern compiles to. */
interface CompiledRule {
  rule: Rule;
  /** The file the rule came from, because two files may hold one rule. */
  source: "user" | "project";
  /**
   * The operator test of the pattern. An open rule carries no pattern, so it
   * tests no value and this field is absent. A test that answered true for an
   * open rule would deny a call that yields no value, which is a decision the
   * permission system does not make today.
   */
  matches?: (value: string) => boolean;
  /**
   * Whether a call path contains the files the pattern names. Only a
   * `file_tree` rule carries this test, because only such a call reads every
   * file under its path. The deny group and the ask group read it, and the
   * allow group does not.
   */
  contains?: (value: string) => boolean;
}

/** One tool in scope, with every rule that covers it, by decision group. */
interface ToolPolicy {
  entry: ToolEntry;
  deny: CompiledRule[];
  ask: CompiledRule[];
  allow: CompiledRule[];
}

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

/**
 * The policy of one session. The load compiles it once, so no tool call reads a
 * file and no tool call compiles a pattern.
 *
 * The compiled rules are keyed by tool name, because a call names one tool and
 * the operator that checks the call comes from that tool's entry. So one rule
 * compiles once per tool entry its tool regex covers, and the walk reads one
 * map entry. That map stays inside, so the policy itself answers the call.
 */
export interface Policy {
  /** Walk the three decision groups for one tool call. */
  decide(toolName: string, input: ToolCallEvent["input"]): Promise<DecisionWalk>;
  /** The decision for a call that no rule matched. */
  defaultDecision: Decision;
  /** The level the human set, which says which decisions print. */
  verbosity: Verbosity;
  /** Every rule tool regex that named no tool in scope. */
  unmatchedToolRegexes: string[];
  /** The name of every tool entry that both files declared. */
  toolCollisions: string[];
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
 * value, so the walk already answered for it and this pass skips it. A
 * `file_tree` rule matches a second way, which is a call path that contains the
 * files its pattern names.
 */
function matchAnyValue(
  group: readonly CompiledRule[],
  values: readonly string[],
): GroupMatch | undefined {
  for (const { rule, source, matches, contains } of group) {
    if (matches === undefined) continue;
    const matchedOn = values.find((value) => matches(value) || contains?.(value) === true);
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
 *
 * A `file_tree` call that names no path searches the working directory, so the
 * working directory is the value there. A call that holds no string under the
 * argument yields no value, because no path was named.
 */
async function valuesOf(entry: ToolEntry, argument: Argument, cwd: string): Promise<string[]> {
  if (entry.operator === "file_tree" && argument.missing) return [cwd];
  const value = argument.value;
  if (value === undefined) return [];
  if (namesAPath(entry.operator)) return [normalizePath(value, cwd)];
  if (entry.operator === "command") return snippetsOf(value);
  return [value];
}

/** Whether the operator reads its value as a path, so both sides normalize. */
function namesAPath(operator: ToolEntry["operator"]): boolean {
  return operator === "path" || operator === "file_tree";
}

/**
 * A tool field is a regex, anchored so that `read|grep` covers those two tools
 * and nothing else. An uncompilable regex throws, and the load turns a throw
 * into a block of every call of the session.
 */
function toolRegex(tool: string): RegExp {
  try {
    return new RegExp(`^(?:${tool})$`);
  } catch (error) {
    const cause = error instanceof Error ? error.message : String(error);
    throw new SettingsError(`the tool regex "${tool}" does not compile: ${cause}`);
  }
}

function compile(
  rule: Rule,
  source: CompiledRule["source"],
  operator: ToolEntry["operator"],
  cwd: string,
): CompiledRule {
  if (rule.pattern === undefined) return { rule, source };

  // A path pattern normalizes here, so no tool call normalizes it and a
  // relative pattern means "inside the project". A command carries the path as
  // the author typed it, and a glob matches a value verbatim, so neither one
  // normalizes.
  const resolved = namesAPath(operator) ? normalizePath(rule.pattern, cwd) : rule.pattern;

  // The standard glob skips a segment that starts with a dot, so `dot` is on
  // and a deny on the project catches `.env`. The `bash` option demotes the
  // slash to an ordinary character, which a command line needs and a path does
  // not. A pattern stays anchored either way, so `ls *` misses `lsof`.
  const matcher = picomatch(resolved, { dot: true, bash: operator === "command" });

  // picomatch takes a second argument that switches its return to an object,
  // and an array method would pass the index there. So one argument only.
  const compiled: CompiledRule = { rule, source, matches: (value) => matcher(value) };
  if (operator !== "file_tree") return compiled;

  // A tree call reads every file under one path, so a deny and an ask also have
  // to catch a call on a directory above those files. The literal base of the
  // pattern is the topmost path the pattern names, and `picomatch.scan` returns
  // it.
  // A brace stops that base, so `~/.{ssh,aws}/**` carries the home directory
  // here. A directory above `~/.ssh` sits above `~` too, so the containment
  // match still covers every call the brace names.
  const base = normalizePath(picomatch.scan(rule.pattern).base, cwd);

  // A pattern whose base is the working directory names files inside the
  // project, and a search of the project is the normal case. So such a pattern
  // keeps the pattern match alone, and the shipped deny on `**/.env*` denies no
  // search of the project root.
  if (base === cwd) return compiled;
  return { ...compiled, contains: (value) => containsPath(value, base) };
}

/**
 * Compile the policy of one session from the two settings files. It reads no
 * file and it names no host, so a test supplies the two settings objects.
 */
export function policyOf(user: Settings, project: Settings, cwd: string): Policy {
  const merged = mergeSettings(user, project);

  // A built-in entry wins over a file entry, so a file can neither remove a
  // built-in tool from scope nor soften the operator that checks it.
  const entries = new Map<string, ToolEntry>([...Object.entries(merged.tools), ...BUILTIN_TOOLS]);

  const tools = new Map<string, ToolPolicy>();
  const matched = new Set<string>();
  for (const [toolName, entry] of entries) {
    const tool: ToolPolicy = { entry, deny: [], ask: [], allow: [] };
    for (const group of DECISION_GROUPS) {
      for (const { rule, source } of merged.rules[group]) {
        if (!toolRegex(rule.tool).test(toolName)) continue;
        matched.add(rule.tool);
        tool[group].push(compile(rule, source, entry.operator, cwd));
      }
    }
    tools.set(toolName, tool);
  }

  // A rule that names no tool in scope decides no call, so a typo in it would
  // pass unseen without a word at session start.
  const unmatched = new Set<string>();
  for (const group of DECISION_GROUPS) {
    for (const { rule } of merged.rules[group]) {
      if (!matched.has(rule.tool)) unmatched.add(rule.tool);
    }
  }

  const defaultDecision = merged.defaultDecision;

  return {
    /**
     * Walk the three decision groups for one tool call. A tool with no entry
     * and an unmatched call take the default decision, which is ask unless the
     * file sets another word. A pattern rule misses a call whose argument is
     * absent or holds no string.
     */
    async decide(toolName, input) {
      const fallback: DecisionWalk = { decision: defaultDecision };

      // A tool with no entry is out of scope, and the policy holds one entry
      // per tool in scope, with every rule that covers it already compiled.
      const tool = tools.get(toolName);
      if (tool === undefined) return fallback;
      const entry = tool.entry;

      // A call in scope that supplies no string there yields no value, so every
      // pattern rule misses it. A call that names the argument nowhere points
      // at a wrong tool entry, which only the human can correct, so the
      // decision walk carries the name onward.
      const argument = stringArgument(input, entry.arg);
      const missing: Pick<DecisionWalk, "missingArgument"> = {};
      // A `file_tree` call that names no path searches the working directory,
      // which is what the host does, so the human has no tool entry to correct.
      if (argument.missing && entry.operator !== "file_tree") {
        missing.missingArgument = entry.arg;
      }

      let values: string[];
      try {
        values = await valuesOf(entry, argument, cwd);
      } catch (error) {
        // A built-in deny runs before any rule, so no rule and no setting
        // switches it off. It is a refusal, not a fault, so the loop keeps
        // running.
        if (error instanceof CommandError) return { decision: "deny", message: error.message };
        throw error;
      }

      for (const decision of DECISION_GROUPS) {
        const group = tool[decision];

        // A rule with no pattern switches the whole tool on or off, so it needs
        // no value from the call, and it covers every value of the allow
        // quantifier.
        const open = group.find(({ matches }) => matches === undefined);
        if (open !== undefined) {
          return { decision, rule: open.rule, ruleSource: open.source, ...missing };
        }

        const matched =
          decision === "allow" ? matchEveryValue(group, values) : matchAnyValue(group, values);
        if (matched !== undefined) return { decision, ...matched, ...missing };
      }
      return { ...fallback, ...missing };
    },
    defaultDecision,
    verbosity: merged.verbosity,
    unmatchedToolRegexes: [...unmatched],
    toolCollisions: merged.toolCollisions,
  };
}
