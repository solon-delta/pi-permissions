import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  CustomToolCallEvent,
  ToolCallEvent,
  ToolCallEventResult,
} from "@earendil-works/pi-coding-agent";
import start, {
  type PermissionContext,
  type PermissionHandler,
  type PermissionHost,
} from "../index.ts";

const ENV_AGENT_DIR = "PI_CODING_AGENT_DIR";
const SETTINGS_FILE_NAME = "pi-permissions.json";

export interface FakeHostOptions {
  /** The settings file content, written verbatim. No file when absent. */
  settings?: string;
  /** Whether dialog-capable UI is available. */
  hasUI?: boolean;
  /** The human's answer to every confirm dialog. */
  answer?: boolean;
  /** Whether project-local trust is active. */
  projectTrusted?: boolean;
}

interface FakeContext extends PermissionContext {
  cwd: string;
  isProjectTrusted(): boolean;
}

export interface FakeHost {
  agentDir: string;
  cwd: string;
  /** One entry per confirm dialog the extension opened. */
  confirms: string[];
  call(toolName: string, input: CustomToolCallEvent["input"]): Promise<ToolCallEventResult | void>;
}

/**
 * Start the extension against a fake host. The settings files are real files
 * in a temporary directory, so no filesystem call is faked.
 */
export function startExtension(options: FakeHostOptions): FakeHost {
  const agentDir = mkdtempSync(join(tmpdir(), "pi-permissions-agent-"));
  const cwd = mkdtempSync(join(tmpdir(), "pi-permissions-cwd-"));
  if (options.settings !== undefined) {
    writeFileSync(join(agentDir, SETTINGS_FILE_NAME), options.settings);
  }

  const confirms: string[] = [];
  const ctx: FakeContext = {
    hasUI: options.hasUI ?? false,
    cwd,
    isProjectTrusted: () => options.projectTrusted ?? false,
    ui: {
      confirm: async (title, message) => {
        confirms.push(`${title}: ${message}`);
        return options.answer ?? false;
      },
    },
  };

  let handler: PermissionHandler | undefined;
  const pi: PermissionHost = {
    on: (_event, registered) => {
      handler = registered;
    },
  };
  start(pi);

  return {
    agentDir,
    cwd,
    confirms,
    call: async (toolName, input) => {
      if (handler === undefined) throw new Error("the extension registered no tool_call handler");
      const event: ToolCallEvent = { type: "tool_call", toolCallId: "call-1", toolName, input };
      process.env[ENV_AGENT_DIR] = agentDir;
      return handler(event, ctx);
    },
  };
}
