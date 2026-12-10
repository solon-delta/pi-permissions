import type { Verdict } from "./decide.ts";
import { type Rule, SettingsError } from "./settings.ts";

/** The two entry types this extension writes into the session record. */
export const DECISION_ENTRY = "pi-permissions:decision";
export const ERROR_ENTRY = "pi-permissions:error";

/**
 * The record of one decision. It holds the system-only facts, and the entry
 * base already carries the id, the parent id, and the timestamp.
 */
export interface DecisionEntry {
  toolCallId: string;
  /** The tool the call named. The rule's own `tool` key holds a regex instead. */
  toolName: string;
  /** The resolved verdict, which is allow or deny. An ask is already answered. */
  decision: "allow" | "deny";
  decidedBy: "rule" | "user" | "default" | "ask-no-ui";
  /** The file the rule came from, absent on a default decision. */
  ruleSource?: "user" | "project";
  /** The matched rule entry verbatim, so a reader sees every key written. */
  rule?: Rule;
  /** The snippet of a command, or the normalized value of a path. */
  matchedOn?: string;
}

/** The record of one permission error. Both failures block a call. */
export interface ErrorEntry {
  message: string;
  /** The settings file that holds the fault. A thrown handler names no file. */
  file?: string;
}

/** The payload of either entry type, which is what the record holds. */
export type RecordEntry = DecisionEntry | ErrorEntry;

/** The host call one entry rides out on. The host supplies id and timestamp. */
export type Appender = (customType: string, data: RecordEntry) => void;

/** One answered tool call, which is what a decision entry reports. */
export interface Decided {
  toolCallId: string;
  toolName: string;
  decision: DecisionEntry["decision"];
  verdict: Verdict;
  hasUI: boolean;
  /** Every rule the project file held, because two files may hold one rule. */
  projectRules: ReadonlySet<Rule>;
}

/**
 * Who answered the call. Every answer a person gave in a dialog reads `user`,
 * whether a rule or the default decision opened that dialog, because the
 * record exists to answer why the call ran. A matched ask rule that reached no
 * dialog reads `ask-no-ui`. A decision with no dialog and no rule reads
 * `default`, which covers the default decision and a built-in deny.
 */
function decidedBy(verdict: Verdict, hasUI: boolean): DecisionEntry["decidedBy"] {
  if (verdict.decision === "ask") {
    if (hasUI) return "user";
    return verdict.rule === undefined ? "default" : "ask-no-ui";
  }
  return verdict.rule === undefined ? "default" : "rule";
}

/**
 * Record one decision, an allow included, because a too-wide allow is the case
 * the record exists for.
 */
export function recordDecision(append: Appender, call: Decided): void {
  const entry: DecisionEntry = {
    toolCallId: call.toolCallId,
    toolName: call.toolName,
    decision: call.decision,
    decidedBy: decidedBy(call.verdict, call.hasUI),
  };
  const { rule, matchedOn } = call.verdict;
  if (rule !== undefined) {
    // Two files may hold one rule, so the source rides beside it.
    entry.ruleSource = call.projectRules.has(rule) ? "project" : "user";
    entry.rule = rule;
  }
  if (matchedOn !== undefined) entry.matchedOn = matchedOn;
  append(DECISION_ENTRY, entry);
}

/** The message of a failure, whatever value the throw carried. */
export function causeOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

/**
 * Record one error, so a blocked call states its cause in the record too. The
 * message rides back, because the human hears the same words.
 */
export function recordError(append: Appender, cause: unknown): string {
  const entry: ErrorEntry = { message: causeOf(cause) };
  if (cause instanceof SettingsError && cause.file !== undefined) entry.file = cause.file;
  append(ERROR_ENTRY, entry);
  return entry.message;
}
