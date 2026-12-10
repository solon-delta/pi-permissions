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
  type Decision,
  defaultDecisionOf,
  loadProjectSettings,
  loadSettings,
  mergeSettings,
  normalizePatterns,
  type PathPatterns,
  SETTINGS_FILE_NAME,
  type Settings,
  SettingsError,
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

/** The part of the host extension API this extension uses. */
export interface PermissionHost {
  on(event: "tool_call", handler: PermissionHandler): void;
  on(event: "session_start", handler: SessionStartHandler): void;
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
  const { settings, toolCollisions } = mergeSettings(user, project);
  return { settings, pathPatterns: normalizePatterns(settings, ctx.cwd), toolCollisions };
}

export default function (pi: PermissionHost) {
  let loaded: Loaded | undefined;
  // The name of every tool that warned already. A warning on every call of one
  // tool would flood the session, so each tool warns once.
  const warnedTools = new Set<string>();

  /** The settings, read once per session and held for every later call. */
  function load(ctx: PermissionContext): Loaded {
    return (loaded ??= loadBoth(ctx));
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
