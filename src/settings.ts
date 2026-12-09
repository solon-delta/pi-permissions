import { existsSync, readFileSync } from "node:fs";
import { type Static, Type } from "typebox";
import { Check, Errors } from "typebox/value";

export const SETTINGS_FILE_NAME = "pi-permissions.json";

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
export type ToolEntry = Static<typeof ToolEntry>;
export type Rule = Static<typeof RuleEntry>;
export type Settings = Static<typeof SettingsFile>;

/** A fault in what the human wrote, as opposed to a fault in this extension. */
export class SettingsError extends Error {}

/** The decision for a call that no rule matched. The shipped word is ask. */
export function defaultDecisionOf(settings: Settings): Decision {
  return settings.defaultDecision ?? "ask";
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
    throw new SettingsError(`${path}: ${cause}`);
  }

  if (!Check(SettingsFile, parsed)) {
    const [first] = Errors(SettingsFile, parsed);
    const key = first?.instancePath === "" ? "(root)" : first?.instancePath;
    throw new SettingsError(`${path}: ${key} ${first?.message ?? "is invalid"}`);
  }
  return parsed;
}
