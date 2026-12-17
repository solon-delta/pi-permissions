import type { ToolEntry } from "./settings.ts";

/**
 * The built-in tool entries. They live in code, so no settings file can take a
 * built-in tool out of scope. A human who wants that writes an allow rule with
 * no pattern, which stays visible in the file.
 *
 * PowerShell carries no entry on purpose. A bash parse of a PowerShell line is
 * a silent bypass, so a PowerShell call takes the default decision.
 */
export const BUILTIN_TOOLS: ReadonlyMap<string, ToolEntry> = new Map([
  ["bash", { arg: "command", operator: "command" }],
  ["read", { arg: "path", operator: "path" }],
  ["edit", { arg: "path", operator: "path" }],
  ["write", { arg: "path", operator: "path" }],
  ["grep", { arg: "path", operator: "file_tree" }],
  ["find", { arg: "path", operator: "file_tree" }],
  ["ls", { arg: "path", operator: "file_tree" }],
]);
