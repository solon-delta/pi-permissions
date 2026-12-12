import picomatch from "picomatch";
import { normalizePath } from "./paths.ts";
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

/** One rule of a decision group, with the test its pattern compiles to. */
export interface CompiledRule {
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
}

/** One tool in scope, with every rule that covers it, by decision group. */
export interface ToolPolicy {
  entry: ToolEntry;
  deny: CompiledRule[];
  ask: CompiledRule[];
  allow: CompiledRule[];
}

/**
 * The policy of one session. The load compiles it once, so no tool call reads a
 * file and no tool call compiles a pattern.
 *
 * It is keyed by tool name, because a call names one tool and the operator that
 * checks the call comes from that tool's entry. So one rule compiles once per
 * tool entry its tool regex covers, and the walk reads one map entry.
 */
export interface Policy {
  tools: ReadonlyMap<string, ToolPolicy>;
  /** The decision for a call that no rule matched. */
  defaultDecision: Decision;
  /** The level the human set, which says which decisions print. */
  verbosity: Verbosity;
  /** The working directory, which a relative path pattern is relative to. */
  cwd: string;
  /** Every rule tool regex that named no tool in scope. */
  unmatchedToolRegexes: string[];
  /** The name of every tool entry that both files declared. */
  toolCollisions: string[];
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
  const resolved = operator === "path" ? normalizePath(rule.pattern, cwd) : rule.pattern;

  // The standard glob skips a segment that starts with a dot, so `dot` is on
  // and a deny on the project catches `.env`. The `bash` option demotes the
  // slash to an ordinary character, which a command line needs and a path does
  // not. A pattern stays anchored either way, so `ls *` misses `lsof`.
  const matcher = picomatch(resolved, { dot: true, bash: operator === "command" });

  // picomatch takes a second argument that switches its return to an object,
  // and an array method would pass the index there. So one argument only.
  return { rule, source, matches: (value) => matcher(value) };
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

  return {
    tools,
    defaultDecision: merged.defaultDecision,
    verbosity: merged.verbosity,
    cwd,
    unmatchedToolRegexes: [...unmatched],
    toolCollisions: merged.toolCollisions,
  };
}
