import { join } from "node:path";
import {
  CONFIG_DIR_NAME,
  getAgentDir,
  type SessionStartEvent,
  type ToolCallEvent,
  type ToolCallEventResult,
} from "@earendil-works/pi-coding-agent";
import { type Component, Text } from "@earendil-works/pi-tui";
import { decide, unmatchedToolRegexes, type Verdict } from "./src/decide.ts";
import {
  type Decision,
  defaultDecisionOf,
  loadProjectSettings,
  loadSettings,
  mergeSettings,
  normalizePatterns,
  type PathPatterns,
  type Rule,
  SETTINGS_FILE_NAME,
  type Settings,
  SettingsError,
  type Verbosity,
  verbosityOf,
  writeShippedSettings,
} from "./src/settings.ts";

/** The part of the host context this extension reads. */
export interface PermissionContext {
  hasUI: boolean;
  /** The working directory, which a relative path pattern is relative to. */
  cwd: string;
  /** Whether the human trusts this project, which gates the project file. */
  isProjectTrusted(): boolean;
  ui: {
    confirm(title: string, message: string): Promise<boolean>;
    notify(message: string, type?: "info" | "warning" | "error"): void;
  };
}

export type PermissionHandler = (
  event: ToolCallEvent,
  ctx: PermissionContext,
) => Promise<ToolCallEventResult | void>;

export type SessionStartHandler = (
  event: SessionStartEvent,
  ctx: PermissionContext,
) => Promise<void>;

/**
 * One run of the extension's command. The argument string arrives verbatim,
 * and the host reads no value from the result.
 */
export type CommandHandler = (args: string, ctx: PermissionContext) => Promise<void>;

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

/** The part of the host extension API this extension uses. */
export interface PermissionHost {
  on(event: "tool_call", handler: PermissionHandler): void;
  on(event: "session_start", handler: SessionStartHandler): void;
  /** Append one session entry. The host supplies the id and the timestamp. */
  appendEntry(customType: string, data: RecordEntry): void;
  /** Register the printer of one entry type. The host replays it on a resume. */
  registerEntryRenderer(customType: string, renderer: PermissionRenderer): void;
  /** Register one slash command. The name carries no slash. */
  registerCommand(name: string, options: { description: string; handler: CommandHandler }): void;
}

/** The two entry types this extension writes into the session record. */
const DECISION_ENTRY = "pi-permissions:decision";
const ERROR_ENTRY = "pi-permissions:error";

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

/**
 * Who answered the call. An ask rule answered by the human reads `user`, and
 * the same rule with no dialog reads `ask-no-ui`. A default decision and a
 * built-in deny carry no rule, so both read `default`.
 */
function decidedBy(verdict: Verdict, hasUI: boolean): DecisionEntry["decidedBy"] {
  if (verdict.rule === undefined) return "default";
  if (verdict.decision !== "ask") return "rule";
  return hasUI ? "user" : "ask-no-ui";
}

/**
 * Resolve an ask into an answer. With UI the human answers. Without UI the
 * walk stops, so a matched ask rule takes the default decision, and an ask
 * default resolves to deny.
 */
async function resolveAsk(
  ctx: PermissionContext,
  toolName: string,
  verdict: Verdict,
  settings: Settings,
): Promise<Decision> {
  // An ask is the one decision that waits on a person, so the human hears of
  // it. An allow and a deny need no word.
  const call =
    verdict.matchedOn === undefined
      ? `the ${toolName} call`
      : `the ${toolName} call on ${verdict.matchedOn}`;
  if (ctx.hasUI) {
    ctx.ui.notify(`pi-permissions asks about ${call}`, "info");
    const allowed = await ctx.ui.confirm("Permission", `Allow ${call}?`);
    // The answer covers this call only. Nothing is stored, so an identical
    // call later asks again.
    return allowed ? "allow" : "deny";
  }
  // No dialog can reach the human here, so the walk stops at the ask rule and
  // the default decision answers for the absent human. An ask default has no
  // answer of its own, so it resolves to deny.
  ctx.ui.notify(`pi-permissions has no dialog, so ${call} takes the default decision`, "warning");
  const fallback = verdict.rule === undefined ? "ask" : defaultDecisionOf(settings);
  return fallback === "allow" ? "allow" : "deny";
}

/** The merged policy, the normalized patterns, and the load-time warnings. */
interface Loaded {
  settings: Settings;
  pathPatterns: PathPatterns;
  toolCollisions: string[];
  projectRules: ReadonlySet<Rule>;
}

/**
 * Merge the user file with the project file. A cloned repository must not
 * widen the policy, so the project file is read under project trust only.
 */
function loadBoth(ctx: PermissionContext): Loaded {
  const user = loadSettings(join(getAgentDir(), SETTINGS_FILE_NAME));
  const project = ctx.isProjectTrusted()
    ? loadProjectSettings(join(ctx.cwd, CONFIG_DIR_NAME, SETTINGS_FILE_NAME))
    : {};
  const { settings, toolCollisions, projectRules } = mergeSettings(user, project);
  return {
    settings,
    pathPatterns: normalizePatterns(settings, ctx.cwd),
    toolCollisions,
    projectRules,
  };
}

/** The three levels in strictness order, so an index says which lines print. */
const LEVELS: readonly Verbosity[] = ["quiet", "normal", "verbose"];

/** Whether one word of the human names a level. */
function isVerbosity(word: string): word is Verbosity {
  return LEVELS.some((level) => level === word);
}

/**
 * The lowest level that prints one entry. An error prints at every level,
 * because a hidden error hides a blocked call. A deny prints at every level
 * too, for the same reason.
 *
 * An ask already cost the human a dialog, so it sits one level below a silent
 * allow. The record names an answered ask rule `user`, and it names an
 * answered ask default `default`, so the second case reads as a plain allow.
 */
function lowestLevel(entry: RecordEntry): Verbosity {
  if (!("decision" in entry)) return "quiet";
  if (entry.decision === "deny") return "quiet";
  return entry.decidedBy === "user" ? "normal" : "verbose";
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

export default function (pi: PermissionHost) {
  let loaded: Loaded | undefined;
  // The level the human set in the file. The renderer runs before the first
  // tool call on a resume, so it starts at the shipped level.
  let verbosity: Verbosity = "normal";
  // The name of every tool that warned already. A warning on every call of one
  // tool would flood the session, so each tool warns once.
  const warnedTools = new Set<string>();

  /** The settings, read once per session and held for every later call. */
  function load(ctx: PermissionContext): Loaded {
    if (loaded === undefined) {
      loaded = loadBoth(ctx);
      verbosity = verbosityOf(loaded.settings);
    }
    return loaded;
  }

  // One renderer prints both entry types, because both lines share a shape. A
  // level change reaches later lines only, since the host redraws nothing.
  const renderer: PermissionRenderer = (entry, { expanded }, theme) => {
    const data = entry.data;
    if (data === undefined) return undefined;
    if (LEVELS.indexOf(verbosity) < LEVELS.indexOf(lowestLevel(data))) return undefined;
    const text =
      "decision" in data
        ? decisionText(data, expanded, theme)
        : `pi-permissions ${theme.fg("error", "error")}: ${data.message}`;
    return new Text(text, 1, 0);
  };
  for (const type of [DECISION_ENTRY, ERROR_ENTRY]) pi.registerEntryRenderer(type, renderer);

  // The human debugs a rule with this command, so no edit of the file is
  // needed. The command writes no file, so a restart reads the file level
  // again.
  pi.registerCommand("permissions-verbosity", {
    description: "Set the level of the permission lines for this session",
    handler: async (args, ctx) => {
      const word = args.trim();
      if (word === "") {
        ctx.ui.notify(`pi-permissions verbosity is ${verbosity}`, "info");
        return;
      }
      if (!isVerbosity(word)) {
        ctx.ui.notify("pi-permissions verbosity takes quiet, normal, or verbose", "error");
        return;
      }
      verbosity = word;
      // The host exposes no call that redraws the transcript, so the new level
      // reaches later lines only.
      ctx.ui.notify(`pi-permissions verbosity is now ${word}`, "info");
    },
  });

  /** Record one error, so a blocked call states its cause in the record too. */
  function recordError(message: string, file: string | undefined): void {
    const entry: ErrorEntry = { message };
    if (file !== undefined) entry.file = file;
    pi.appendEntry(ERROR_ENTRY, entry);
  }

  // A rule that names no tool in scope decides nothing, so the human hears
  // about it once, before the first call. The first-run write runs here too,
  // so no tool call ever waits on disk.
  pi.on("session_start", async (_event, ctx) => {
    const path = join(getAgentDir(), SETTINGS_FILE_NAME);
    try {
      writeShippedSettings(path);
    } catch (error) {
      const cause = error instanceof Error ? error.message : String(error);
      // The permission system then holds no rule, so every call in scope asks.
      // The human needs the word, because that is not the shipped policy.
      ctx.ui.notify(`pi-permissions could not write ${path}: ${cause}`, "warning");
    }

    try {
      const { settings, toolCollisions } = load(ctx);
      for (const tool of unmatchedToolRegexes(settings)) {
        ctx.ui.notify(
          `pi-permissions: the rule tool "${tool}" matches no tool in scope`,
          "warning",
        );
      }
      // Two files declare one custom tool, and the human reads only one of the
      // two entries in the walk. So the collision needs a word.
      for (const tool of toolCollisions) {
        ctx.ui.notify(
          `pi-permissions: the project file redefines the tool "${tool}", so the user entry wins`,
          "warning",
        );
      }
    } catch (error) {
      const cause = error instanceof Error ? error.message : String(error);
      recordError(cause, error instanceof SettingsError ? error.file : undefined);
      ctx.ui.notify(`pi-permissions failed: ${cause}`, "warning");
    }
  });

  // The host loop has no try and catch, so a thrown handler would let the tool
  // run. This body wraps itself and blocks on every error.
  pi.on("tool_call", async (event, ctx) => {
    try {
      const loaded = load(ctx);
      const verdict = await decide(
        loaded.settings,
        loaded.pathPatterns,
        event.toolName,
        event.input,
        ctx.cwd,
      );

      if (verdict.missingArgument !== undefined && !warnedTools.has(event.toolName)) {
        warnedTools.add(event.toolName);
        ctx.ui.notify(
          `pi-permissions: the ${event.toolName} call carries no "${verdict.missingArgument}" string, so no rule tests it`,
          "warning",
        );
      }
      const decision =
        verdict.decision === "ask"
          ? await resolveAsk(ctx, event.toolName, verdict, loaded.settings)
          : verdict.decision;

      // Every decision lands in the record, an allow included, because a
      // too-wide allow is the case the record exists for.
      const entry: DecisionEntry = {
        toolCallId: event.toolCallId,
        toolName: event.toolName,
        decision: decision === "allow" ? "allow" : "deny",
        decidedBy: decidedBy(verdict, ctx.hasUI),
      };
      if (verdict.rule !== undefined) {
        // Two files may hold one rule, so the source rides beside it.
        entry.ruleSource = loaded.projectRules.has(verdict.rule) ? "project" : "user";
        entry.rule = verdict.rule;
      }
      if (verdict.matchedOn !== undefined) entry.matchedOn = verdict.matchedOn;
      pi.appendEntry(DECISION_ENTRY, entry);

      if (decision === "allow") return;
      return {
        block: true,
        reason:
          verdict.rule?.message ??
          verdict.message ??
          `pi-permissions denied ${event.toolName} by the ${
            verdict.rule === undefined ? "default decision" : "matched rule"
          }`,
      };
    } catch (error) {
      const cause = error instanceof Error ? error.message : String(error);
      recordError(cause, error instanceof SettingsError ? error.file : undefined);
      // The wording states that the block is an error, so the human and the
      // model never read a crash as a refusal of the call.
      const reason = `pi-permissions error, not a refusal: ${cause}`;
      // The human hears of every permission error, because a silent error
      // looks like a policy that blocks the work.
      ctx.ui.notify(reason, "error");
      // A fault in the settings file blocks the call and leaves the loop
      // running, so the human can fix the file. Any other error is a fault in
      // this extension, and it ends the loop.
      return { block: true, reason, terminate: !(error instanceof SettingsError) };
    }
  });
}
