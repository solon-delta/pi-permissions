import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { type Static, Type } from "typebox";
import { Check, Errors } from "typebox/value";
import { normalizePath } from "./paths.ts";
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
    operator: Type.Union([Type.Literal("command"), Type.Literal("path"), Type.Literal("glob")]),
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

/** The normalized form of each rule pattern, keyed by the pattern itself. */
export type PathPatterns = ReadonlyMap<string, string>;

/**
 * The loaded policy of one session. One tool call decides against this whole
 * object, so the load happens once and no call reads a file.
 */
export interface Policy {
  /** The merged rules of the user file and the project file. */
  settings: Settings;
  pathPatterns: PathPatterns;
  /** The working directory, which a relative path pattern is relative to. */
  cwd: string;
  /** The name of every tool entry that both files declared. */
  toolCollisions: string[];
  /** Every rule the project file held, for the record of a decision. */
  projectRules: ReadonlySet<Rule>;
}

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
export function defaultDecisionOf(settings: Settings): Decision {
  return settings.defaultDecision ?? "ask";
}

/** The level that says which decisions print. The shipped level is normal. */
export function verbosityOf(settings: Settings): Verbosity {
  return settings.verbosity ?? "normal";
}

/**
 * Normalize every rule pattern once, right after the load. So no tool call
 * normalizes a pattern, and a relative pattern means "inside the project".
 */
export function normalizePatterns(settings: Settings, cwd: string): PathPatterns {
  const patterns = new Map<string, string>();
  for (const group of DECISION_GROUPS) {
    for (const rule of settings.rules?.[group] ?? []) {
      if (rule.pattern !== undefined) patterns.set(rule.pattern, normalizePath(rule.pattern, cwd));
    }
  }
  return patterns;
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

/** The six tools the path operator checks. */
const PATH_TOOL_NAMES = ["read", "edit", "write", "grep", "find", "ls"] as const;

/** The two of them that write a file, so no shipped allow rule names either. */
const WRITING_PATH_TOOLS: readonly string[] = ["edit", "write"];

/** The six tools as one regex for a rule. */
const PATH_TOOLS = PATH_TOOL_NAMES.join("|");

/** The four read-only tools, derived so the two lists cannot drift apart. */
const READING_PATH_TOOLS = PATH_TOOL_NAMES.filter(
  (name) => !WRITING_PATH_TOOLS.includes(name),
).join("|");

const CREDENTIAL_PATH = "a credential path is out of scope";
const CREDENTIAL_TEXT = "a credential path is out of scope for a shell command";
const ESCALATION = "privilege escalation is out of scope";
const GIT_WRITE = "a git call that writes a file is out of scope";

/** The directories that hold a key or a token of the human. */
const SECRET_DIRS = "{ssh,aws,gnupg,kube,docker}";

/** The git subcommands that overwrite or remove a file in the project. */
const GIT_WRITES =
  "{checkout,restore,reset,clean,rm,mv,stash,apply,am,cherry-pick,revert,merge,rebase,pull}";

/** The git subcommands that only read, which the shipped policy allows. */
const GIT_READS =
  "{status,log,diff,show,blame,describe,shortlog,rev-parse,ls-files,ls-tree,cat-file}";

/**
 * The policy a fresh install starts from. It allows the four read-only tools
 * and read-only git, and it denies the two cases the permission system exists for,
 * which are a credential path and privilege escalation.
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
      { tool: PATH_TOOLS, pattern: `~/.${SECRET_DIRS}`, message: CREDENTIAL_PATH },
      { tool: PATH_TOOLS, pattern: `~/.${SECRET_DIRS}/**`, message: CREDENTIAL_PATH },
      { tool: PATH_TOOLS, pattern: "~/.config/{gh,gcloud}/**", message: CREDENTIAL_PATH },
      {
        tool: PATH_TOOLS,
        pattern: "~/.{netrc,npmrc,pypirc,git-credentials}",
        message: CREDENTIAL_PATH,
      },
      { tool: PATH_TOOLS, pattern: "**/.env*", message: CREDENTIAL_PATH },
      { tool: PATH_TOOLS, pattern: "**/*.{pem,key,p12,pfx}", message: CREDENTIAL_PATH },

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
      { tool: "bash", pattern: `git ${GIT_WRITES}*`, message: GIT_WRITE },
      { tool: "bash", pattern: `*/git ${GIT_WRITES}*`, message: GIT_WRITE },
    ],
    allow: [
      // These four tools read a path, and none of them writes a file or runs a
      // program. Every deny rule above still beats this rule.
      { tool: READING_PATH_TOOLS },
      { tool: "bash", pattern: `git ${GIT_READS}*` },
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

/** The merged policy, with the name of every tool entry both files declare. */
export interface Merged {
  settings: Settings;
  toolCollisions: string[];
  /**
   * Every rule the project file supplied. The merge drops the file a rule came
   * from, and the session record names it, because two files may hold one rule.
   */
  projectRules: ReadonlySet<Rule>;
}

/**
 * Merge the two files. Each decision group concatenates, and the deny group
 * still runs first, so a user deny beats a project allow. The tools sections
 * take a union by key, and the user entry wins a collision.
 */
export function mergeSettings(user: Settings, project: Settings): Merged {
  const rules: NonNullable<Settings["rules"]> = {};
  const projectRules = new Set<Rule>();
  for (const group of DECISION_GROUPS) {
    for (const rule of project.rules?.[group] ?? []) projectRules.add(rule);
    const merged = [...(user.rules?.[group] ?? []), ...(project.rules?.[group] ?? [])];
    if (merged.length > 0) rules[group] = merged;
  }
  return {
    settings: { ...user, tools: { ...project.tools, ...user.tools }, rules },
    toolCollisions: Object.keys(project.tools ?? {}).filter(
      (name) => user.tools?.[name] !== undefined,
    ),
    projectRules,
  };
}
