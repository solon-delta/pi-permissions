import { join } from "node:path";
import {
  CONFIG_DIR_NAME,
  type ExtensionAPI,
  type ExtensionContext,
  getAgentDir,
} from "@earendil-works/pi-coding-agent";
import {
  type Appender,
  causeOf,
  type DecisionEntry,
  type ErrorEntry,
  recordDecision,
  recordError,
  type RecordEntry,
} from "./src/record.ts";
import { type DecisionWalk, type Policy, policyOf } from "./src/policy.ts";
import {
  type Decision,
  loadProjectSettings,
  loadSettings,
  SETTINGS_FILE_NAME,
  SettingsError,
  writeShippedSettings,
} from "./src/settings.ts";

// The record payload is what the host stores, so a test of the permission
// system reads it through this one module.
export type { DecisionEntry, ErrorEntry, RecordEntry };

/** The words that open every block reason, so the model names the source. */
const REASON_PREFIX = "Permission System: ";

/** The answer to one ask. Each denial form states its own cause. */
type AskAnswer = "allow" | "human-denied" | "no-dialog-denied";

/**
 * Resolve an ask into an answer. With UI the human answers. Without UI the
 * walk stops, so a matched ask rule takes the default decision, and an ask
 * default resolves to deny.
 */
async function resolveAsk(
  ctx: ExtensionContext,
  toolName: string,
  walk: DecisionWalk,
  defaultDecision: Decision,
): Promise<AskAnswer> {
  const call =
    walk.matchedOn === undefined
      ? `the ${toolName} call`
      : `the ${toolName} call on ${walk.matchedOn}`;
  if (ctx.hasUI) {
    // The dialog is the whole display of an ask. No notification precedes it.
    const allowed = await ctx.ui.confirm("Permission", `Allow ${call}?`);
    // The answer covers this call only. Nothing is stored, so an identical
    // call later asks again.
    return allowed ? "allow" : "human-denied";
  }
  // No dialog can reach the human here, so the walk stops at the ask rule and
  // the default decision answers for the absent human. An ask default has no
  // answer of its own, so it resolves to deny.
  const fallback = walk.rule === undefined ? "ask" : defaultDecision;
  return fallback === "allow" ? "allow" : "no-dialog-denied";
}

/**
 * Merge the user file with the project file. A cloned repository must not
 * widen the policy, so the project file is read under project trust only.
 */
function loadPolicy(ctx: ExtensionContext): Policy {
  const user = loadSettings(join(getAgentDir(), SETTINGS_FILE_NAME));
  const project = ctx.isProjectTrusted()
    ? loadProjectSettings(join(ctx.cwd, CONFIG_DIR_NAME, SETTINGS_FILE_NAME))
    : {};
  return policyOf(user, project, ctx.cwd);
}

/** One answered tool call, with the ask's own wording when an ask denied it. */
interface Answered {
  verdict: "allow" | "deny";
  askReason?: string;
}

/**
 * Answer an ask, and state the cause when it denies. A human no reads the
 * human, and a default decision that answers for an absent human says so.
 */
async function answerOfAsk(
  ctx: ExtensionContext,
  toolName: string,
  walk: DecisionWalk,
  policy: Policy,
): Promise<Answered> {
  if (walk.decision !== "ask") {
    return { verdict: walk.decision === "allow" ? "allow" : "deny" };
  }
  const answer = await resolveAsk(ctx, toolName, walk, policy.defaultDecision);
  if (answer === "allow") return { verdict: "allow" };
  if (answer === "human-denied") {
    const message = walk.rule?.message;
    const denial = "the human denied this call in the dialog";
    return { verdict: "deny", askReason: message === undefined ? denial : `${denial}: ${message}` };
  }
  return {
    verdict: "deny",
    askReason: "no dialog was available, so the default decision denied this call",
  };
}

export default function (pi: ExtensionAPI) {
  let loaded: Policy | undefined;
  // The name of every tool that warned already. A warning on every call of one
  // tool would flood the session, so each tool warns once.
  const warnedTools = new Set<string>();
  const append: Appender = (customType, data) => pi.appendEntry(customType, data);

  /** The policy, compiled once per session and held for every later call. */
  function load(ctx: ExtensionContext): Policy {
    loaded ??= loadPolicy(ctx);
    return loaded;
  }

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
      const { unmatchedToolRegexes, toolCollisions } = load(ctx);
      for (const tool of unmatchedToolRegexes) {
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

  // The host dispatch catches nothing, so a thrown handler reaches the agent.
  // The agent then blocks the call with the raw error text, which reads as a
  // refusal and leaves no record. So this body wraps itself and blocks with its
  // own wording.
  pi.on("tool_call", async (event, ctx) => {
    // The one point that returns a block, so the prefix covers every reason
    // source: a rule message, a railguard message, the fallback text, and the
    // error text.
    const block = (reason: string) => ({ block: true, reason: `${REASON_PREFIX}${reason}` });
    try {
      const policy = load(ctx);
      const walk = await policy.decide(event.toolName, event.input);

      if (walk.missingArgument !== undefined && !warnedTools.has(event.toolName)) {
        warnedTools.add(event.toolName);
        ctx.ui.notify(
          `pi-permissions: the ${event.toolName} call carries no "${walk.missingArgument}" key, so no rule tests it`,
          "warning",
        );
      }
      const { verdict, askReason } = await answerOfAsk(ctx, event.toolName, walk, policy);

      recordDecision(append, {
        toolCallId: event.toolCallId,
        toolName: event.toolName,
        verdict,
        walk,
        hasUI: ctx.hasUI,
      });

      if (verdict === "allow") return;
      return block(
        askReason ??
          walk.rule?.message ??
          walk.message ??
          `denied ${event.toolName} by the ${
            walk.rule === undefined ? "default decision" : "matched rule"
          }`,
      );
    } catch (error) {
      // The wording states that the block is an error, so the human and the
      // model never read a crash as a refusal of the call.
      const detail = recordError(append, error);
      // The human hears of every permission error, because a silent error
      // looks like a policy that blocks the work.
      ctx.ui.notify(`pi-permissions error, not a refusal: ${detail}`, "error");
      // A fault in the settings file blocks the call and leaves the loop
      // running, so the human can fix the file. Any other error is a fault in
      // the permission system, and it ends the loop.
      return {
        ...block(`error, not a refusal: ${detail}`),
        terminate: !(error instanceof SettingsError),
      };
    }
  });
}
