import { join } from "node:path";
import {
  getAgentDir,
  type ToolCallEvent,
  type ToolCallEventResult,
} from "@earendil-works/pi-coding-agent";
import { decide, type Verdict } from "./src/decide.ts";
import {
  type Decision,
  defaultDecisionOf,
  loadSettings,
  normalizePatterns,
  type PathPatterns,
  SETTINGS_FILE_NAME,
  type Settings,
  SettingsError,
} from "./src/settings.ts";

/** The part of the host context this extension reads. */
export interface PermissionContext {
  hasUI: boolean;
  /** The working directory, which a relative path pattern is relative to. */
  cwd: string;
  ui: {
    confirm(title: string, message: string): Promise<boolean>;
    notify(message: string, type?: "info" | "warning" | "error"): void;
  };
}

export type PermissionHandler = (
  event: ToolCallEvent,
  ctx: PermissionContext,
) => Promise<ToolCallEventResult | void>;

/** The part of the host extension API this extension uses. */
export interface PermissionHost {
  on(event: "tool_call", handler: PermissionHandler): void;
}

/**
 * Resolve an ask into an answer. With UI the human answers. Without UI the
 * walk stops, so a matched ask rule takes the default decision, and an ask
 * default resolves to deny.
 */
async function resolveAsk(
  ctx: PermissionContext,
  verdict: Verdict,
  settings: Settings,
): Promise<Decision> {
  if (ctx.hasUI) {
    const allowed = await ctx.ui.confirm(
      "Permission",
      `Allow ${verdict.matchedOn ?? "this call"}?`,
    );
    return allowed ? "allow" : "deny";
  }
  const fallback = verdict.rule === undefined ? "ask" : defaultDecisionOf(settings);
  return fallback === "allow" ? "allow" : "deny";
}

export default function (pi: PermissionHost) {
  let settings: Settings | undefined;
  let pathPatterns: PathPatterns | undefined;

  // The host loop has no try and catch, so a thrown handler would let the tool
  // run. This body wraps itself and blocks on every error.
  pi.on("tool_call", async (event, ctx) => {
    try {
      settings ??= loadSettings(join(getAgentDir(), SETTINGS_FILE_NAME));
      pathPatterns ??= normalizePatterns(settings, ctx.cwd);
      const verdict = await decide(settings, pathPatterns, event.toolName, event.input, ctx.cwd);
      const decision =
        verdict.decision === "ask" ? await resolveAsk(ctx, verdict, settings) : verdict.decision;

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
