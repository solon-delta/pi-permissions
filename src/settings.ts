import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { type Static, Type } from "typebox";
import { Check, Errors } from "typebox/value";
import { BUILTIN_TOOLS } from "./tools.ts";

export const SETTINGS_FILE_NAME = "pi-permissions.json";

/** The three decision groups in strictness order. A match stops the walk. */
export const DECISION_GROUPS = ["deny", "ask", "allow"] as const;

const DecisionWord = Type.Union([Type.Literal("allow"), Type.Literal("deny"), Type.Literal("ask")]);

const Verbosity = Type.Union([
  Type.Literal("quiet"),
  Type.Literal("normal"),
  Type.Literal("verbose"),
]);

const ToolEntry = Type.Object(
  {
    arg: Type.String(),
    operator: Type.Union([
      Type.Literal("command"),
      Type.Literal("path"),
      Type.Literal("file_tree"),
      Type.Literal("glob"),
    ]),
  },
  { additionalProperties: false },
);

const RuleEntry = Type.Object(
  {
    tool: Type.String(),
    pattern: Type.Optional(Type.String()),
    message: Type.Optional(Type.String()),
  },
  { additionalProperties: false },
);

const Rules = Type.Object(
  {
    deny: Type.Optional(Type.Array(RuleEntry)),
    ask: Type.Optional(Type.Array(RuleEntry)),
    allow: Type.Optional(Type.Array(RuleEntry)),
  },
  { additionalProperties: false },
);

const SettingsFile = Type.Object(
  {
    tools: Type.Optional(Type.Record(Type.String(), ToolEntry)),
    rules: Type.Optional(Rules),
    defaultDecision: Type.Optional(DecisionWord),
    verbosity: Type.Optional(Verbosity),
  },
  { additionalProperties: false },
);

export type Decision = Static<typeof DecisionWord>;
export type Verbosity = Static<typeof Verbosity>;
export type ToolEntry = Static<typeof ToolEntry>;
export type Rule = Static<typeof RuleEntry>;
export type Settings = Static<typeof SettingsFile>;

/** A fault in what the human wrote, as opposed to a fault in the permission system. */
export class SettingsError extends Error {
  /** The file that holds the fault. A fault in a rule names no file. */
  readonly file: string | undefined;

  constructor(message: string, file?: string) {
    super(message);
    this.file = file;
  }
}

/** The decision for a call that no rule matched. The shipped word is ask. */
function defaultDecisionOf(settings: Settings): Decision {
  return settings.defaultDecision ?? "ask";
}

/** The level that says which decisions print. The shipped level is normal. */
function verbosityOf(settings: Settings): Verbosity {
  return settings.verbosity ?? "normal";
}

/**
 * Read and validate one settings file. An absent file loads as an empty
 * settings object. Every other failure throws, and the message names the file.
 */
export function loadSettings(path: string): Settings {
  if (!existsSync(path)) return {};

  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    const cause = error instanceof Error ? error.message : String(error);
    throw new SettingsError(`${path}: ${cause}`, path);
  }

  if (!Check(SettingsFile, parsed)) {
    const [first] = Errors(SettingsFile, parsed);
    const key = first?.instancePath === "" ? "(root)" : first?.instancePath;
    throw new SettingsError(`${path}: ${key} ${first?.message ?? "is invalid"}`, path);
  }

  // The tools section declares a custom tool only. A built-in name there is a
  // load error, so nobody weakens a built-in entry without a word.
  for (const name of Object.keys(parsed.tools ?? {})) {
    if (BUILTIN_TOOLS.has(name)) {
      throw new SettingsError(`${path}: tools.${name} names a built-in tool`, path);
    }
  }
  return parsed;
}

/** The six tools whose checked argument names a file or a tree of files. */
const FILE_TOOL_NAMES = ["read", "edit", "write", "grep", "find", "ls"] as const;

/** The two of them that write a file, so no shipped allow rule names either. */
const WRITING_FILE_TOOLS: readonly string[] = ["edit", "write"];

/** The six tools as one regex for a rule. */
const FILE_TOOLS = FILE_TOOL_NAMES.join("|");

/** The four read-only tools, derived so the two lists cannot drift apart. */
const READING_FILE_TOOLS = FILE_TOOL_NAMES.filter(
  (name) => !WRITING_FILE_TOOLS.includes(name),
).join("|");

const CREDENTIAL_PATH = "a credential path is out of scope";
const CREDENTIAL_TEXT = "a credential path is out of scope for a shell command";
const ESCALATION = "privilege escalation is out of scope";
const GIT_PUSH = "a git push that rewrites or removes a remote ref is out of scope";
const GIT_EXEC = "a git call that runs a program of its own is out of scope";

/** The directories that hold a key or a token of the human. */
const SECRET_DIRS = "{ssh,aws,gnupg,kube,docker}";

/** The program under both spellings, bare and by its full path. */
const GIT = "{git,*/git}";

/**
 * The `git push` flags that overwrite or remove a ref in the remote repository.
 * A plain push adds a commit, and the remote keeps every commit it had, so a
 * plain push matches no rule here and falls through to the default decision.
 */
const PUSH_DESTROYS = "{-f,-d,--force*,--delete,--mirror,--prune}";

/**
 * The git subcommands the shipped policy allows. Each one touches the local
 * repository alone, which is ordinary development.
 *
 * Three local calls stay out of this list, so each one asks. `clean` removes an
 * untracked file, `reset` drops an uncommitted change, and `restore` overwrites
 * one. No commit holds that work, so git cannot bring it back.
 */
const GIT_LOCAL =
  "{status,log,diff,show,blame,describe,shortlog,rev-parse,ls-files,ls-tree,cat-file," +
  "add,commit,branch,switch,checkout,tag,merge,rebase,cherry-pick,revert,stash," +
  "mv,rm,apply,am,bisect,worktree,reflog,fetch,pull,init}";

/**
 * The policy a fresh install starts from. It allows the four read-only tools
 * and local git, and it denies the three cases the permission system exists for,
 * which are a credential path, privilege escalation, and a push that rewrites
 * the remote repository.
 *
 * A local git call is reversible, because the repository keeps the old commit
 * and the reflog names it. A force push removes a commit from a repository the
 * human cannot reach, so that call is a deny.
 *
 * No allow rule names an interpreter, and none names `git grep`. An allowed
 * interpreter reopens arbitrary execution, because the permission system never
 * reads the script it runs. `git grep -O` runs a program too.
 *
 * Every shipped rule sits in the file, and none sits in code. A code layer
 * would hide an allowed call from the file the human reads.
 */
export const SHIPPED_SETTINGS: Settings = {
  tools: {},
  rules: {
    deny: [
      { tool: FILE_TOOLS, pattern: `~/.${SECRET_DIRS}`, message: CREDENTIAL_PATH },
      { tool: FILE_TOOLS, pattern: `~/.${SECRET_DIRS}/**`, message: CREDENTIAL_PATH },
      { tool: FILE_TOOLS, pattern: "~/.config/{gh,gcloud}/**", message: CREDENTIAL_PATH },
      {
        tool: FILE_TOOLS,
        pattern: "~/.{netrc,npmrc,pypirc,git-credentials}",
        message: CREDENTIAL_PATH,
      },
      { tool: FILE_TOOLS, pattern: "**/.env*", message: CREDENTIAL_PATH },
      { tool: FILE_TOOLS, pattern: "**/*.{pem,key,p12,pfx}", message: CREDENTIAL_PATH },

      // A command carries the path as the author typed it, and no operator
      // normalizes that text. So a bash rule matches the spelling instead.
      { tool: "bash", pattern: `*.${SECRET_DIRS}/*`, message: CREDENTIAL_TEXT },
      {
        tool: "bash",
        pattern: "*{.env,.netrc,.npmrc,.pypirc,.git-credentials,id_rsa,id_ed25519}*",
        message: CREDENTIAL_TEXT,
      },

      // A program named by its full path is a different string, so every rule
      // below names both forms. Bare `su` carries no argument.
      { tool: "bash", pattern: "{sudo,sudoedit,doas,pkexec}*", message: ESCALATION },
      { tool: "bash", pattern: "*/{sudo,sudoedit,doas,pkexec}*", message: ESCALATION },
      { tool: "bash", pattern: "{su,*/su}", message: ESCALATION },
      { tool: "bash", pattern: "{su,*/su} *", message: ESCALATION },

      // A flag reaches the push either first or after the remote, so the two
      // rules name the two positions. The space before the flag keeps a branch
      // name such as `my-dev` out of the match.
      { tool: "bash", pattern: `${GIT} push ${PUSH_DESTROYS}*`, message: GIT_PUSH },
      { tool: "bash", pattern: `${GIT} push * ${PUSH_DESTROYS}*`, message: GIT_PUSH },
      // `git push origin :topic` removes the remote branch too.
      { tool: "bash", pattern: `${GIT} push * :*`, message: GIT_PUSH },

      // These two subcommands carry a flag that runs a program, and the allow
      // rule below names both subcommands.
      { tool: "bash", pattern: `${GIT} {rebase,bisect} *{-x,--exec}*`, message: GIT_EXEC },
    ],
    allow: [
      // These four tools read a path, and none of them writes a file or runs a
      // program. Every deny rule above still beats this rule.
      { tool: READING_FILE_TOOLS },
      { tool: "bash", pattern: `${GIT} ${GIT_LOCAL}*` },
    ],
  },
  defaultDecision: "ask",
  verbosity: "normal",
};

/**
 * Write the shipped policy when the user file is absent, and write nothing else
 * ever. A later run reads what the human left there, so a deleted rule stays
 * deleted and no key is back-filled.
 *
 * The project file is never written, because that path sits inside the
 * repository of the human.
 */
export function writeShippedSettings(path: string): void {
  if (existsSync(path)) return;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(SHIPPED_SETTINGS, null, 2)}\n`);
}

/** The two keys the user owns alone. A repository must change neither one. */
const USER_ONLY_KEYS = ["defaultDecision", "verbosity"] as const;

/**
 * Read and validate the project file. The schema is shared with the user file,
 * so a user-only key is a separate step after the schema check. A repository
 * that names one would open every tool, or rewrite the human's transcript.
 */
export function loadProjectSettings(path: string): Settings {
  const settings = loadSettings(path);
  for (const key of USER_ONLY_KEYS) {
    if (settings[key] !== undefined) {
      throw new SettingsError(`${path}: ${key} belongs to the user file only`, path);
    }
  }
  return settings;
}

/**
 * One rule, with the file it came from. The session record names that file,
 * and the merge is the step that still knows it, because two files may hold one
 * rule.
 */
export interface SourcedRule {
  rule: Rule;
  source: "user" | "project";
}

/**
 * The two files as one policy. It is not a `Settings`, because a `Settings` is
 * the shape of one file and a rule here names the file it came from.
 */
export interface Merged {
  tools: NonNullable<Settings["tools"]>;
  rules: Record<Decision, SourcedRule[]>;
  defaultDecision: Decision;
  verbosity: Verbosity;
  /** The name of every tool entry that both files declared. */
  toolCollisions: string[];
}

/**
 * Merge the two files. Each decision group concatenates, and the deny group
 * still runs first, so a user deny beats a project allow. The tools sections
 * take a union by key, and the user entry wins a collision.
 */
export function mergeSettings(user: Settings, project: Settings): Merged {
  const sourced = (settings: Settings, source: SourcedRule["source"], group: Decision) =>
    (settings.rules?.[group] ?? []).map((rule): SourcedRule => ({ rule, source }));
  const merged = (group: Decision) => [
    ...sourced(user, "user", group),
    ...sourced(project, "project", group),
  ];

  return {
    tools: { ...project.tools, ...user.tools },
    rules: { deny: merged("deny"), ask: merged("ask"), allow: merged("allow") },
    defaultDecision: defaultDecisionOf(user),
    verbosity: verbosityOf(user),
    toolCollisions: Object.keys(project.tools ?? {}).filter(
      (name) => user.tools?.[name] !== undefined,
    ),
  };
}
