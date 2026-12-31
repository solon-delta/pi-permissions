import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type Static, Type } from "typebox";
import { Check } from "typebox/value";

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

const SETTINGS_FILE_NAME = "pi-permissions.json";
const READ_FILE_NAME = "secret.txt";
/** How long one record may take. A test fails here instead of hanging forever. */
const RECORD_TIMEOUT_MS = 60_000;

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

/** What one tool call ended with, as pi writes it on stdout. */
const ToolCallOutcome = Type.Object({
  type: Type.Literal("tool_execution_end"),
  toolName: Type.String(),
  isError: Type.Boolean(),
  result: Type.Object({
    content: Type.Array(Type.Object({ type: Type.String(), text: Type.Optional(Type.String()) })),
  }),
});
export type ToolCallOutcome = Static<typeof ToolCallOutcome>;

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
  nextOutcome(): Promise<ToolCallOutcome>;
  stop(): void;
}

/**
 * The strict JSONL split pi's protocol asks for. `node:readline` also splits on
 * U+2028 and U+2029, which are valid inside a JSON string, so it is unfit here.
 */
function* linesOf(text: string): Generator<string> {
  for (const line of text.split("\n")) {
    const record = line.endsWith("\r") ? line.slice(0, -1) : line;
    if (record !== "") yield record;
  }
}

/** One caller waiting on a record of one shape. */
interface Waiter {
  /** Settle the caller with this record, when the record has their shape. */
  take(record: PiRecord): boolean;
  /** Settle the caller with a failure, because no record will come. */
  fail(error: Error): void;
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
      "faux/faux-1",
    ],
    {
      cwd,
      stdio: ["pipe", "pipe", "pipe"],
      env: {
        ...process.env,
        PI_CODING_AGENT_DIR: agentDir,
        PI_PERMISSIONS_TEST_READ_PATH: readPath,
      },
    },
  );

  /** Every record no caller has read yet, in arrival order. */
  const unread: PiRecord[] = [];
  /** Every caller waiting on a record, in call order. */
  const waiting: Waiter[] = [];
  let stderr = "";
  let partial = "";

  child.stderr.on("data", (chunk: Buffer) => {
    stderr += chunk.toString();
  });

  child.stdout.on("data", (chunk: Buffer) => {
    partial += chunk.toString();
    const lastBreak = partial.lastIndexOf("\n");
    if (lastBreak === -1) return;
    const whole = partial.slice(0, lastBreak);
    partial = partial.slice(lastBreak + 1);
    for (const line of linesOf(whole)) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch {
        // pi writes JSONL alone, so an unparsed line is a fault of this host.
        // Dropping it lets the awaited record decide the test.
        continue;
      }
      if (!Check(PiRecord, parsed)) continue;
      const record: PiRecord = parsed;
      const caller = waiting.findIndex((waiter) => waiter.take(record));
      if (caller === -1) unread.push(record);
      else waiting.splice(caller, 1);
    }
  });

  let exit: Error | undefined;
  child.on("exit", (code) => {
    exit = new Error(`pi exited with code ${code} before the awaited record. Stderr:\n${stderr}`);
    for (const waiter of waiting.splice(0)) waiter.fail(exit);
  });

  /**
   * The next unread record of one shape. A record no caller asks for waits in
   * turn, because pi writes many records per prompt.
   */
  function next<T extends typeof ConfirmRequest | typeof ToolCallOutcome>(
    schema: T,
    name: string,
  ): Promise<Static<T>> {
    return new Promise<Static<T>>((resolve, reject) => {
      const ready = unread.find((record): record is PiRecord & Static<T> => Check(schema, record));
      if (ready !== undefined) {
        unread.splice(unread.indexOf(ready), 1);
        resolve(ready);
        return;
      }
      if (exit !== undefined) {
        reject(exit);
        return;
      }
      const timer = setTimeout(() => {
        reject(new Error(`no ${name} record in ${RECORD_TIMEOUT_MS}ms. Stderr:\n${stderr}`));
      }, RECORD_TIMEOUT_MS);
      waiting.push({
        take: (record) => {
          if (!Check(schema, record)) return false;
          clearTimeout(timer);
          resolve(record);
          return true;
        },
        fail: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
    });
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
    nextOutcome: () => next(ToolCallOutcome, "tool call outcome"),
    stop: () => {
      child.kill("SIGTERM");
    },
  };
}
