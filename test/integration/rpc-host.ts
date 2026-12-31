import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { type Static, Type } from "typebox";
import { Check } from "typebox/value";
import { ENV_READ_PATH, FAUX_MODEL, FAUX_PROVIDER } from "./fixtures/faux-provider.ts";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "..", "..");
const PI_CLI = join(
  repoRoot,
  "node_modules",
  "@earendil-works",
  "pi-coding-agent",
  "dist",
  "cli.js",
);
const PERMISSIONS_EXTENSION = join(repoRoot, "index.ts");
const FAUX_PROVIDER_EXTENSION = join(here, "fixtures", "faux-provider.ts");

const ENV_AGENT_DIR = "PI_CODING_AGENT_DIR";
const SETTINGS_FILE_NAME = "pi-permissions.json";
const READ_FILE_NAME = "secret.txt";
/** How long one record may take. A test fails here instead of hanging forever. */
const RECORD_TIMEOUT_MS = 60_000;
/** How often the wait for one record reads the records that arrived. */
const POLL_MS = 10;

/**
 * What every record on pi's stdout carries. The host parses one line into this
 * envelope, so no later read of that record handles raw text.
 */
const PiRecord = Type.Object({ type: Type.String() });
type PiRecord = Static<typeof PiRecord>;

/**
 * The ask, as pi writes it on stdout. The permission system opens one confirm
 * dialog per ask, and pi carries that dialog as this record.
 */
const ConfirmRequest = Type.Object({
  type: Type.Literal("extension_ui_request"),
  id: Type.String(),
  method: Type.Literal("confirm"),
  title: Type.String(),
  message: Type.String(),
});
export type ConfirmRequest = Static<typeof ConfirmRequest>;

/** One tool call that ended, as pi writes it on stdout. */
const ToolCallEnd = Type.Object({
  type: Type.Literal("tool_execution_end"),
  toolName: Type.String(),
  isError: Type.Boolean(),
  result: Type.Object({
    content: Type.Array(Type.Object({ type: Type.String(), text: Type.Optional(Type.String()) })),
  }),
});
export type ToolCallEnd = Static<typeof ToolCallEnd>;

/** The three answers a client may send to a confirm request. */
export type ConfirmAnswer = { confirmed: boolean } | { cancelled: true };

export interface RpcAgent {
  /** The file the scripted `read` call names. */
  readPath: string;
  /** The text that file holds, which an allowed call returns. */
  readText: string;
  /** Send one prompt, which the faux provider answers with one `read` call. */
  prompt(message: string): void;
  /** Answer one confirm request, as a client does. */
  answer(id: string, answer: ConfirmAnswer): void;
  /** The next ask the permission system sent. */
  nextConfirm(): Promise<ConfirmRequest>;
  /** The next tool call that ended. */
  nextToolCallEnd(): Promise<ToolCallEnd>;
  /** Kill pi and drop both temporary directories. */
  stop(): void;
}

/**
 * Start pi in RPC mode with the permission system loaded and a faux provider
 * that answers one prompt with one `read` call.
 *
 * The agent directory is a fresh temporary directory, so the run reads the
 * settings file the test wrote and never a file of the human.
 */
export function startRpcAgent(settings: string): RpcAgent {
  const agentDir = mkdtempSync(join(tmpdir(), "pi-permissions-rpc-agent-"));
  const cwd = mkdtempSync(join(tmpdir(), "pi-permissions-rpc-cwd-"));
  writeFileSync(join(agentDir, SETTINGS_FILE_NAME), settings);

  const readPath = join(cwd, READ_FILE_NAME);
  const readText = "the file the agent asked for";
  writeFileSync(readPath, `${readText}\n`);

  const child: ChildProcessWithoutNullStreams = spawn(
    process.execPath,
    [
      PI_CLI,
      "--mode",
      "rpc",
      "--no-session",
      "--no-extensions",
      "--no-skills",
      "--no-prompt-templates",
      "--no-context-files",
      "--offline",
      "--extension",
      PERMISSIONS_EXTENSION,
      "--extension",
      FAUX_PROVIDER_EXTENSION,
      "--model",
      `${FAUX_PROVIDER}/${FAUX_MODEL}`,
    ],
    {
      cwd,
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, [ENV_AGENT_DIR]: agentDir, [ENV_READ_PATH]: readPath },
    },
  );

  /** Every record no caller has read yet, in arrival order. */
  const unread: PiRecord[] = [];
  let stderr = "";
  let partial = "";
  let exit: Error | undefined;

  child.stderr.on("data", (chunk: Buffer) => {
    stderr += chunk.toString();
  });

  child.stdout.on("data", (chunk: Buffer) => {
    partial += chunk.toString();
    const lastBreak = partial.lastIndexOf("\n");
    if (lastBreak === -1) return;
    const whole = partial.slice(0, lastBreak);
    partial = partial.slice(lastBreak + 1);
    // pi's protocol is strict JSONL, so `\n` alone ends a record and a client
    // strips any trailing `\r`. `node:readline` also splits on U+2028 and
    // U+2029, which are valid inside a JSON string, so it is unfit here.
    for (const line of whole.split("\n")) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(line.endsWith("\r") ? line.slice(0, -1) : line);
      } catch {
        // pi writes JSONL alone, so an unparsed line is a fault of this host.
        // Dropping it lets the awaited record decide the test.
        continue;
      }
      if (Check(PiRecord, parsed)) unread.push(parsed);
    }
  });

  child.on("exit", (code) => {
    exit = new Error(`pi exited with code ${code} before the awaited record. Stderr:\n${stderr}`);
  });

  /**
   * The next unread record of one shape. A record no caller asks for stays in
   * the backlog, because pi writes many records per prompt.
   */
  async function next<T extends typeof ConfirmRequest | typeof ToolCallEnd>(
    schema: T,
    name: string,
  ): Promise<Static<T>> {
    const deadline = Date.now() + RECORD_TIMEOUT_MS;
    while (Date.now() < deadline) {
      const ready = unread.find((record): record is PiRecord & Static<T> => Check(schema, record));
      if (ready !== undefined) {
        unread.splice(unread.indexOf(ready), 1);
        return ready;
      }
      if (exit !== undefined) throw exit;
      await sleep(POLL_MS);
    }
    throw new Error(`no ${name} record in ${RECORD_TIMEOUT_MS}ms. Stderr:\n${stderr}`);
  }

  function send(command: string): void {
    child.stdin.write(`${command}\n`);
  }

  return {
    readPath,
    readText,
    prompt: (message) => send(JSON.stringify({ type: "prompt", message })),
    answer: (id, answer) => send(JSON.stringify({ type: "extension_ui_response", id, ...answer })),
    nextConfirm: () => next(ConfirmRequest, "confirm request"),
    nextToolCallEnd: () => next(ToolCallEnd, "tool call end"),
    stop: () => {
      child.kill("SIGTERM");
      for (const directory of [agentDir, cwd]) rmSync(directory, { recursive: true, force: true });
    },
  };
}
