import { type Component, Text } from "@earendil-works/pi-tui";
import type { DecisionEntry, RecordEntry } from "./record.ts";
import type { Verbosity } from "./settings.ts";

/** The part of the TUI theme a decision line colours itself with. */
export interface PermissionTheme {
  fg(color: string, text: string): string;
}

/** The part of a stored session entry the renderer reads. */
export interface PermissionEntry {
  customType: string;
  data?: RecordEntry;
}

/**
 * One line of the transcript. The collapsed form and the expanded form share
 * this one function, and a hidden line returns nothing.
 */
export type PermissionRenderer = (
  entry: PermissionEntry,
  options: { expanded: boolean },
  theme: PermissionTheme,
) => Component | undefined;

/** The three levels in strictness order, so an index says which lines print. */
export const LEVELS: readonly Verbosity[] = ["quiet", "normal", "verbose"];

export function isVerbosity(word: string): word is Verbosity {
  return LEVELS.some((level) => level === word);
}

/**
 * The lowest level that prints one decision. A deny prints at every level,
 * because a hidden deny hides a blocked call.
 *
 * An ask cost the human a dialog, or it failed for want of one, so both forms
 * sit one level below a silent allow. A silent allow is an allow that a rule or
 * the default decision gave with no dialog.
 */
function lowestLevel(entry: DecisionEntry): Verbosity {
  if (entry.decision === "deny") return "quiet";
  return entry.decidedBy === "rule" || entry.decidedBy === "default" ? "verbose" : "normal";
}

/**
 * The text of one decision line. It never repeats the tool call, which the
 * transcript already shows above it, so the matched value stays in the record.
 */
function decisionText(entry: DecisionEntry, expanded: boolean, theme: PermissionTheme): string {
  const word = theme.fg(entry.decision === "deny" ? "error" : "success", entry.decision);
  let line = `pi-permissions ${word} ${entry.toolName}`;
  if (entry.rule?.message !== undefined) line += `: ${entry.rule.message}`;
  if (!expanded) return line;
  // The expanded form names the rule, so the human finds it in the file.
  if (entry.rule === undefined) return `${line} ${theme.fg("dim", "(the default decision)")}`;
  const pattern = entry.rule.pattern === undefined ? "" : `, pattern "${entry.rule.pattern}"`;
  return `${line} ${theme.fg("dim", `(tool "${entry.rule.tool}"${pattern})`)}`;
}

/** The text of one entry, with the lowest level that prints that text. */
interface Line {
  level: Verbosity;
  text: string;
}

function lineOf(data: RecordEntry, expanded: boolean, theme: PermissionTheme): Line {
  // An error prints at every level, because a hidden error hides a blocked
  // call.
  if (!("decision" in data)) {
    const word = theme.fg("error", "error");
    return { level: "quiet", text: `pi-permissions ${word}: ${data.message}` };
  }
  return { level: lowestLevel(data), text: decisionText(data, expanded, theme) };
}

/**
 * The printer of both entry types, because both lines share a shape. It reads
 * the level on every line, so a level change reaches later lines. The host
 * redraws nothing, so an earlier line keeps the level it printed at.
 */
export function renderer(levelNow: () => Verbosity): PermissionRenderer {
  return (entry, { expanded }, theme) => {
    const data = entry.data;
    if (data === undefined) return undefined;
    const { level, text } = lineOf(data, expanded, theme);
    if (LEVELS.indexOf(levelNow()) < LEVELS.indexOf(level)) return undefined;
    return new Text(text, 1, 0);
  };
}
