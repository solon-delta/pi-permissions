import { join } from "node:path";
import {
  CONFIG_DIR_NAME,
  getAgentDir,
  type SessionStartEvent,
  type ToolCallEvent,
  type ToolCallEventResult,
} from "@earendil-works/pi-coding-agent";
import { decide, unmatchedToolRegexes, type Verdict } from "./src/decide.ts";
import {
  type Appender,
  causeOf,
  DECISION_ENTRY,
  type DecisionEntry,
  ERROR_ENTRY,
  type ErrorEntry,
  recordDecision,
  recordError,
  type RecordEntry,
} from "./src/record.ts";
import {
  defaultDecisionOf,
  loadProjectSettings,
  loadSettings,
  mergeSettings,
  normalizePatterns,
  type Policy,
  SETTINGS_FILE_NAME,
  type Settings,
  SettingsError,
  type Verbosity,
  verbosityOf,
  writeShippedSettings,
} from "./src/settings.ts";
import {
  isVerbosity,
  type PermissionEntry,
  type PermissionRenderer,
  type PermissionTheme,
  renderer,
} from "./src/transcript.ts";

// The record payload and the transcript line are what the host stores and
// prints, so a test of this extension reads both through this one module.
export type {
  DecisionEntry,
  ErrorEntry,
  PermissionEntry,
  PermissionRenderer,
  PermissionTheme,
  RecordEntry,
};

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
): Promise<"allow" | "deny"> {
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

/**
 * Merge the user file with the project file. A cloned repository must not
 * widen the policy, so the project file is read under project trust only.
 */
function loadPolicy(ctx: PermissionContext): Policy {
  const user = loadSettings(join(getAgentDir(), SETTINGS_FILE_NAME));
  const project = ctx.isProjectTrusted()
    ? loadProjectSettings(join(ctx.cwd, CONFIG_DIR_NAME, SETTINGS_FILE_NAME))
    : {};
  const { settings, toolCollisions, projectRules } = mergeSettings(user, project);
  return {
    settings,
    pathPatterns: normalizePatterns(settings, ctx.cwd),
    cwd: ctx.cwd,
    toolCollisions,
    projectRules,
  };
}

export default function (pi: PermissionHost) {
  let loaded: Policy | undefined;
  // The level the human set in the file. The renderer runs before the first
  // tool call on a resume, so it starts at the shipped level.
  let verbosity: Verbosity = "normal";
  // The name of every tool that warned already. A warning on every call of one
  // tool would flood the session, so each tool warns once.
  const warnedTools = new Set<string>();
  const append: Appender = (customType, data) => pi.appendEntry(customType, data);

  /** The settings, read once per session and held for every later call. */
  function load(ctx: PermissionContext): Policy {
    if (loaded === undefined) {
      loaded = loadPolicy(ctx);
      verbosity = verbosityOf(loaded.settings);
    }
    return loaded;
  }

  const line = renderer(() => verbosity);
  for (const type of [DECISION_ENTRY, ERROR_ENTRY]) pi.registerEntryRenderer(type, line);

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

  // A rule that names no tool in scope decides nothing, so the human hears
  // about it once, before the first call. The first-run write runs here too,
  // so no tool call ever waits on disk.
  pi.on("session_start", async (_event, ctx) => {
    const path = join(getAgentDir(), SETTINGS_FILE_NAME);
    try {
      writeShippedSettings(path);
    } catch (error) {
      // The permission system then holds no rule, so every call in scope asks.
      // The human needs the word, because that is not the shipped policy.
      ctx.ui.notify(`pi-permissions could not write ${path}: ${causeOf(error)}`, "warning");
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
      ctx.ui.notify(`pi-permissions failed: ${recordError(append, error)}`, "warning");
    }
  });

  // The host loop has no try and catch, so a thrown handler would let the tool
  // run. This body wraps itself and blocks on every error.
  pi.on("tool_call", async (event, ctx) => {
    try {
      const policy = load(ctx);
      const verdict = await decide(policy, event.toolName, event.input);

      if (verdict.missingArgument !== undefined && !warnedTools.has(event.toolName)) {
        warnedTools.add(event.toolName);
        ctx.ui.notify(
          `pi-permissions: the ${event.toolName} call carries no "${verdict.missingArgument}" key, so no rule tests it`,
          "warning",
        );
      }
      const decision =
        verdict.decision === "ask"
          ? await resolveAsk(ctx, event.toolName, verdict, policy.settings)
          : verdict.decision;

      recordDecision(append, {
        toolCallId: event.toolCallId,
        toolName: event.toolName,
        decision,
        verdict,
        hasUI: ctx.hasUI,
        projectRules: policy.projectRules,
      });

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
      // The wording states that the block is an error, so the human and the
      // model never read a crash as a refusal of the call.
      const reason = `pi-permissions error, not a refusal: ${recordError(append, error)}`;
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
