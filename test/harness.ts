import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  CustomToolCallEvent,
  SessionStartEvent,
  ToolCallEvent,
  ToolCallEventResult,
} from "@earendil-works/pi-coding-agent";
import start, {
  type CommandHandler,
  type PermissionContext,
  type PermissionHandler,
  type PermissionHost,
  type PermissionRenderer,
  type PermissionTheme,
  type RecordEntry,
  type SessionStartHandler,
} from "../index.ts";

const ENV_AGENT_DIR = "PI_CODING_AGENT_DIR";
const SETTINGS_FILE_NAME = "pi-permissions.json";
const CONFIG_DIR_NAME = ".pi";

export interface FakeHostOptions {
  /** The user settings file content, written verbatim. No file when absent. */
  settings?: string;
  /** The agent directory. A fresh temporary directory when absent. */
  agentDir?: string;
  /** The project settings file content, written into the working directory. */
  projectSettings?: string;
  /** Whether dialog-capable UI is available. */
  hasUI?: boolean;
  /** The human's answer to every confirm dialog. */
  answer?: boolean;
  /** The failure message of every confirm dialog. The dialog works when absent. */
  confirmError?: string;
  /** Whether project-local trust is active. */
  projectTrusted?: boolean;
  /**
   * Whether the session writes a file. An unpersisted session keeps no record,
   * so the fake host drops every appended entry.
   */
  persisted?: boolean;
  /**
   * The entries a previous session left in the record. A resumed session starts
   * with these, and the host replays the renderer over them.
   */
  storedEntries?: readonly AppendedEntry[];
}

/** One entry the permission system appended to the session record. */
export interface AppendedEntry {
  customType: string;
  data: RecordEntry;
}

interface FakeContext extends PermissionContext {
  cwd: string;
  isProjectTrusted(): boolean;
}

export interface FakeHost {
  agentDir: string;
  cwd: string;
  /** One entry per confirm dialog the permission system opened. */
  confirms: string[];
  /** One entry per notification the permission system sent, as `type: message`. */
  notifications: string[];
  /** The session record, which holds one entry per append the permission system made. */
  entries: AppendedEntry[];
  /**
   * The transcript, which is one trimmed line per entry the renderer printed.
   * A hidden entry contributes no line, as it does in the real transcript.
   */
  transcript(expanded?: boolean): string[];
  /**
   * The lines the human has read so far. The host prints a line once, when the
   * entry arrives, and it redraws nothing after that.
   */
  screen: string[];
  call(toolName: string, input: CustomToolCallEvent["input"]): Promise<ToolCallEventResult | void>;
  /** Fire the session start event, which the host sends once per session. */
  sessionStart(reason?: SessionStartEvent["reason"]): Promise<void>;
  /** Run the registered command with one argument string, as the human does. */
  command(args: string): Promise<void>;
}

/**
 * Every recorded notification of one kind. A test that counts one kind reads
 * this, because an ask notifies on every ask.
 */
export function notificationsOfType(
  notifications: readonly string[],
  type: "info" | "warning" | "error",
): string[] {
  return notifications.filter((line) => line.startsWith(`${type}: `));
}

/**
 * Start the permission system against a fake host. The settings files are real files
 * in a temporary directory, so no filesystem call is faked.
 */
export function startExtension(options: FakeHostOptions): FakeHost {
  const agentDir = options.agentDir ?? mkdtempSync(join(tmpdir(), "pi-permissions-agent-"));
  const cwd = mkdtempSync(join(tmpdir(), "pi-permissions-cwd-"));
  if (options.settings !== undefined) {
    writeFileSync(join(agentDir, SETTINGS_FILE_NAME), options.settings);
  }
  if (options.projectSettings !== undefined) {
    const configDir = join(cwd, CONFIG_DIR_NAME);
    mkdirSync(configDir, { recursive: true });
    writeFileSync(join(configDir, SETTINGS_FILE_NAME), options.projectSettings);
  }

  const confirms: string[] = [];
  const notifications: string[] = [];
  const ctx: FakeContext = {
    hasUI: options.hasUI ?? false,
    cwd,
    isProjectTrusted: () => options.projectTrusted ?? false,
    ui: {
      confirm: async (title, message) => {
        confirms.push(`${title}: ${message}`);
        if (options.confirmError !== undefined) throw new Error(options.confirmError);
        return options.answer ?? false;
      },
      notify: (message, type) => {
        notifications.push(`${type ?? "info"}: ${message}`);
      },
    },
  };

  let toolCall: PermissionHandler | undefined;
  let sessionStart: SessionStartHandler | undefined;

  // The host declares one `on` overload per event, so a single fake
  // implementation sees the union of both handler types.
  function register(
    event: "tool_call" | "session_start",
    handler: PermissionHandler | SessionStartHandler,
  ): void {
    if (event === "tool_call") {
      // SAFETY: the tool_call overload of `on` takes this handler type only.
      toolCall = handler as PermissionHandler;
    } else {
      // SAFETY: the session_start overload of `on` takes this handler type only.
      sessionStart = handler as SessionStartHandler;
    }
  }

  // The real host holds an unpersisted entry in memory and writes no file. A
  // test reads the record, so the fake drops the entry instead.
  const entries: AppendedEntry[] = [...(options.storedEntries ?? [])];
  const screen: string[] = [];
  const renderers = new Map<string, PermissionRenderer>();

  // The real theme wraps a line in terminal colours, which a human reads as
  // plain text. So the fake theme returns the text itself.
  const theme: PermissionTheme = { fg: (_color, text) => text };

  /** The lines one entry prints now. A hidden entry prints nothing. */
  function render({ customType, data }: AppendedEntry, expanded: boolean): string[] {
    const renderer = renderers.get(customType);
    if (renderer === undefined) {
      throw new Error(`the permission system registered no renderer for ${customType}`);
    }
    const component = renderer({ customType, data }, { expanded }, theme);
    // The width is wide enough that no line wraps, and the component pads
    // every line to it.
    return component === undefined ? [] : component.render(200).map((line) => line.trim());
  }

  let command: CommandHandler | undefined;
  const pi: PermissionHost = {
    on: register,
    appendEntry: (customType, data) => {
      if (!(options.persisted ?? true)) return;
      entries.push({ customType, data });
      screen.push(...render({ customType, data }, false));
    },
    registerEntryRenderer: (customType, renderer) => {
      renderers.set(customType, renderer);
    },
    registerCommand: (_name, options) => {
      command = options.handler;
    },
  };
  start(pi);

  return {
    agentDir,
    cwd,
    confirms,
    notifications,
    entries,
    screen,
    transcript: (expanded = false) => entries.flatMap((entry) => render(entry, expanded)),
    call: async (toolName, input) => {
      if (toolCall === undefined)
        throw new Error("the permission system registered no tool_call handler");
      const event: ToolCallEvent = { type: "tool_call", toolCallId: "call-1", toolName, input };
      process.env[ENV_AGENT_DIR] = agentDir;
      return toolCall(event, ctx);
    },
    sessionStart: async (reason) => {
      if (sessionStart === undefined) {
        throw new Error("the permission system registered no session_start handler");
      }
      process.env[ENV_AGENT_DIR] = agentDir;
      await sessionStart({ type: "session_start", reason: reason ?? "startup" }, ctx);
    },
    command: async (args) => {
      if (command === undefined) throw new Error("the permission system registered no command");
      process.env[ENV_AGENT_DIR] = agentDir;
      await command(args, ctx);
    },
  };
}
