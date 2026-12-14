import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createEventBus,
  createExtensionRuntime,
  type CustomToolCallEvent,
  type ExtensionActions,
  type ExtensionContextActions,
  ExtensionRunner,
  type ExtensionUIContext,
  initTheme,
  ModelRegistry,
  ModelRuntime,
  SessionManager,
  type SessionStartEvent,
  type ToolCallEvent,
  type ToolCallEventResult,
} from "@earendil-works/pi-coding-agent";
import { stripTerminalSequences } from "@earendil-works/pi-tui";
// pi declares this loader in its extensions module, and the package root
// re-exports no name for it. So the harness reads the file itself.
import { loadExtensionFromFactory } from "../node_modules/@earendil-works/pi-coding-agent/dist/core/extensions/loader.js";
import permissions, { type RecordEntry } from "../index.ts";

// pi loads its theme once per process, and the renderer reads it. No test sets
// a theme, so the harness loads the shipped one.
initTheme();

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
  /**
   * The failure message of every record append. The record works when absent.
   * An append that fails inside the catch throws out of the handler.
   */
  appendError?: string;
  /** Whether project-local trust is active. */
  projectTrusted?: boolean;
  /**
   * Whether the session writes a file. An unpersisted session keeps no record,
   * so the host drops every appended entry.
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

let registry: Promise<ModelRegistry> | undefined;

/**
 * pi's runner needs a model registry. No test calls a model, so one offline
 * registry serves every run in the process.
 */
function modelRegistry(): Promise<ModelRegistry> {
  registry ??= ModelRuntime.create({ modelsPath: null, refreshOnCreate: false }).then(
    (runtime) => new ModelRegistry(runtime),
  );
  return registry;
}

/**
 * Start the permission system inside pi's own extension dispatch. The settings
 * files are real files in a temporary directory, so no filesystem call is
 * faked, and every event runs through the real runner.
 */
export async function startExtension(options: FakeHostOptions): Promise<FakeHost> {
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

  const runtime = createExtensionRuntime();
  const extension = await loadExtensionFromFactory(permissions, cwd, createEventBus(), runtime);
  const runner = new ExtensionRunner(
    [extension],
    runtime,
    cwd,
    SessionManager.inMemory(cwd),
    await modelRegistry(),
  );

  // The real theme wraps a line in terminal colours, which a human reads as
  // plain text. The runner carries it before any UI context arrives.
  const theme = runner.getUIContext().theme;

  const confirms: string[] = [];
  const notifications: string[] = [];
  const ui: ExtensionUIContext = {
    confirm: async (title, message) => {
      confirms.push(`${title}: ${message}`);
      if (options.confirmError !== undefined) throw new Error(options.confirmError);
      return options.answer ?? false;
    },
    notify: (message, type) => {
      notifications.push(`${type ?? "info"}: ${message}`);
    },
    theme,
    select: async () => undefined,
    input: async () => undefined,
    editor: async () => undefined,
    custom: () => Promise.reject(new Error("the harness shows no custom component")),
    onTerminalInput: () => () => {},
    setStatus: () => {},
    setWorkingMessage: () => {},
    setWorkingVisible: () => {},
    setWorkingIndicator: () => {},
    setHiddenThinkingLabel: () => {},
    setWidget: () => {},
    setFooter: () => {},
    setHeader: () => {},
    setTitle: () => {},
    pasteToEditor: () => {},
    setEditorText: () => {},
    getEditorText: () => "",
    addAutocompleteProvider: () => {},
    setEditorComponent: () => {},
    getEditorComponent: () => undefined,
    getAllThemes: () => [],
    getTheme: () => undefined,
    setTheme: () => ({ success: false, error: "the harness sets no theme" }),
    getToolsExpanded: () => false,
    setToolsExpanded: () => {},
  };

  // The real host holds an unpersisted entry in memory and writes no file. A
  // test reads the record, so the host drops the entry instead.
  const entries: AppendedEntry[] = [...(options.storedEntries ?? [])];
  const screen: string[] = [];

  /** The lines one entry prints now. A hidden entry prints nothing. */
  function render({ customType, data }: AppendedEntry, expanded: boolean): string[] {
    const line = runner.getEntryRenderer(customType);
    if (line === undefined) {
      throw new Error(`the permission system registered no renderer for ${customType}`);
    }
    const component = line(
      { type: "custom", id: "entry-1", parentId: null, timestamp: "", customType, data },
      { expanded },
      theme,
    );
    // The width is wide enough that no line wraps, and the component pads
    // every line to it. The theme colours every line, and a human reads the
    // text alone, so the colour sequences come off.
    return component === undefined
      ? []
      : component.render(200).map((text) => stripTerminalSequences(text).trim());
  }

  const actions: ExtensionActions = {
    appendEntry: (customType, data) => {
      if (options.appendError !== undefined) throw new Error(options.appendError);
      if (!(options.persisted ?? true)) return;
      // SAFETY: pi types the payload as the caller's own type, and the
      // permission system appends a record entry on every call.
      const entry: AppendedEntry = { customType, data: data as RecordEntry };
      entries.push(entry);
      screen.push(...render(entry, false));
    },
    sendMessage: () => {},
    sendUserMessage: () => {},
    setSessionName: () => {},
    getSessionName: () => undefined,
    setLabel: () => {},
    getActiveTools: () => [],
    getAllTools: () => [],
    setActiveTools: () => {},
    refreshTools: () => {},
    getCommands: () => [],
    setModel: async () => false,
    getThinkingLevel: () => "off",
    setThinkingLevel: () => {},
  };

  const contextActions: ExtensionContextActions = {
    isProjectTrusted: () => options.projectTrusted ?? false,
    getModel: () => undefined,
    getScopedModels: () => [],
    isIdle: () => true,
    getSignal: () => undefined,
    abort: () => {},
    hasPendingMessages: () => false,
    shutdown: () => {},
    getContextUsage: () => undefined,
    compact: () => {},
    getSystemPrompt: () => "",
  };

  runner.bindCore(actions, contextActions);
  runner.bindCommandContext();
  runner.setUIContext(ui, options.hasUI === true ? "tui" : "print");
  // pi reads hasUI from the UI context it holds, and its no-UI context drops
  // every notification. A headless test still reads the notifications, so the
  // host keeps this UI context and answers hasUI itself.
  runner.hasUI = () => options.hasUI ?? false;

  return {
    agentDir,
    cwd,
    confirms,
    notifications,
    entries,
    screen,
    transcript: (expanded = false) => entries.flatMap((entry) => render(entry, expanded)),
    call: async (toolName, input) => {
      const event: ToolCallEvent = { type: "tool_call", toolCallId: "call-1", toolName, input };
      process.env[ENV_AGENT_DIR] = agentDir;
      return runner.emitToolCall(event);
    },
    sessionStart: async (reason) => {
      process.env[ENV_AGENT_DIR] = agentDir;
      await runner.emit({ type: "session_start", reason: reason ?? "startup" });
    },
    command: async (args) => {
      const command = runner.getCommand("permissions-verbosity");
      if (command === undefined) throw new Error("the permission system registered no command");
      process.env[ENV_AGENT_DIR] = agentDir;
      await command.handler(args, runner.createCommandContext());
    },
  };
}
