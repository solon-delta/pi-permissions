import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import type { DecisionEntry, ErrorEntry } from "../index.ts";
import { type AppendedEntry, startExtension } from "./harness.ts";

/** A file that denies one path and allows every other `peek` call. */
const DENY_THE_DOTFILE = `{
  "tools": { "peek": { "arg": "path", "operator": "glob" } },
  "rules": {
    "deny": [{ "tool": "peek", "pattern": "**/.env", "message": "no keys" }],
    "allow": [{ "tool": "peek", "pattern": "**" }]
  }
}`;

/** The decision entries of a record, which is what most tests here read. */
function decisions(entries: readonly AppendedEntry[]): DecisionEntry[] {
  return entries.flatMap((entry) =>
    entry.customType === "pi-permissions:decision" && "verdict" in entry.data ? [entry.data] : [],
  );
}

/** The error entries of a record. Only an error entry carries a message. */
function errors(entries: readonly AppendedEntry[]): ErrorEntry[] {
  return entries.flatMap((entry) =>
    entry.customType === "pi-permissions:error" && "message" in entry.data ? [entry.data] : [],
  );
}

test("a matched deny rule writes a decision entry with the rule verbatim", async () => {
  const host = await startExtension({ settings: DENY_THE_DOTFILE });

  await host.call("peek", { path: "/project/.env" });

  assert.deepEqual(decisions(host.entries), [
    {
      toolCallId: "call-1",
      toolName: "peek",
      verdict: "deny",
      decidedBy: "rule",
      ruleSource: "user",
      rule: { tool: "peek", pattern: "**/.env", message: "no keys" },
      matchedOn: "/project/.env",
    },
  ]);
});

test("a matched allow rule writes a decision entry with the matched snippet", async () => {
  const host = await startExtension({
    settings: `{ "rules": { "allow": [{ "tool": "bash", "pattern": "ls *" }] } }`,
  });

  assert.equal(await host.call("bash", { command: "ls -la" }), undefined);

  assert.deepEqual(decisions(host.entries), [
    {
      toolCallId: "call-1",
      toolName: "bash",
      verdict: "allow",
      decidedBy: "rule",
      ruleSource: "user",
      rule: { tool: "bash", pattern: "ls *" },
      // The record holds the snippet of the command, not the whole line.
      matchedOn: "ls -la",
    },
  ]);
});

test("a path rule records the normalized value", async () => {
  const host = await startExtension({
    settings: `{ "rules": { "deny": [{ "tool": "read", "pattern": "**/.env" }] } }`,
  });

  await host.call("read", { path: "./src/../.env" });

  assert.deepEqual(decisions(host.entries), [
    {
      toolCallId: "call-1",
      toolName: "read",
      verdict: "deny",
      decidedBy: "rule",
      ruleSource: "user",
      rule: { tool: "read", pattern: "**/.env" },
      matchedOn: join(host.cwd, ".env"),
    },
  ]);
});

test("a human answer records decidedBy user", async () => {
  const host = await startExtension({
    settings: `{
      "tools": { "peek": { "arg": "path", "operator": "glob" } },
      "rules": { "ask": [{ "tool": "peek", "pattern": "**" }] }
    }`,
    hasUI: true,
    answer: true,
  });

  await host.call("peek", { path: "/project/a.ts" });

  assert.deepEqual(decisions(host.entries), [
    {
      toolCallId: "call-1",
      toolName: "peek",
      verdict: "allow",
      decidedBy: "user",
      ruleSource: "user",
      rule: { tool: "peek", pattern: "**" },
      matchedOn: "/project/a.ts",
    },
  ]);
});

test("a human answer to an ask default records decidedBy user", async () => {
  const host = await startExtension({
    settings: `{ "tools": { "peek": { "arg": "path", "operator": "glob" } } }`,
    hasUI: true,
    answer: true,
  });

  await host.call("peek", { path: "/project/a.ts" });

  // The ask default opened the dialog, and a person still answered it. Only
  // `user` states that, so the record holds the human answer.
  assert.deepEqual(decisions(host.entries), [
    { toolCallId: "call-1", toolName: "peek", verdict: "allow", decidedBy: "user" },
  ]);
});

test("a matched ask rule with no dialog records decidedBy ask-no-ui", async () => {
  const host = await startExtension({
    settings: `{
      "tools": { "peek": { "arg": "path", "operator": "glob" } },
      "defaultDecision": "deny",
      "rules": { "ask": [{ "tool": "peek", "pattern": "**" }] }
    }`,
    hasUI: false,
  });

  await host.call("peek", { path: "/project/a.ts" });

  assert.deepEqual(decisions(host.entries), [
    {
      toolCallId: "call-1",
      toolName: "peek",
      verdict: "deny",
      decidedBy: "ask-no-ui",
      ruleSource: "user",
      rule: { tool: "peek", pattern: "**" },
      matchedOn: "/project/a.ts",
    },
  ]);
});

test("a default decision records decidedBy default and no rule source", async () => {
  const host = await startExtension({
    settings: `{
      "tools": { "peek": { "arg": "path", "operator": "glob" } },
      "defaultDecision": "deny"
    }`,
  });

  await host.call("peek", { path: "/project/a.ts" });

  // No rule decided the call, so the entry names neither a rule nor a file.
  assert.deepEqual(decisions(host.entries), [
    { toolCallId: "call-1", toolName: "peek", verdict: "deny", decidedBy: "default" },
  ]);
});

test("a project rule records the project file as its source", async () => {
  const host = await startExtension({
    settings: `{ "tools": { "peek": { "arg": "path", "operator": "glob" } } }`,
    projectSettings: `{ "rules": { "allow": [{ "tool": "peek", "pattern": "**" }] } }`,
    projectTrusted: true,
  });

  assert.equal(await host.call("peek", { path: "/project/a.ts" }), undefined);

  assert.deepEqual(decisions(host.entries), [
    {
      toolCallId: "call-1",
      toolName: "peek",
      verdict: "allow",
      decidedBy: "rule",
      ruleSource: "project",
      rule: { tool: "peek", pattern: "**" },
      matchedOn: "/project/a.ts",
    },
  ]);
});

test("a load error writes an error entry with the message and the file", async () => {
  const host = await startExtension({ settings: `{ "tools": }` });

  await host.call("peek", { path: "/a" });

  const [entry] = errors(host.entries);
  assert.equal(host.entries.length, 1);
  assert.equal(entry?.file, join(host.agentDir, "pi-permissions.json"));
  assert.match(entry?.message ?? "", /JSON/);
});

test("a thrown handler writes an error entry that names no file", async () => {
  const host = await startExtension({
    settings: `{
      "tools": { "peek": { "arg": "path", "operator": "glob" } },
      "rules": { "ask": [{ "tool": "peek" }] }
    }`,
    hasUI: true,
    confirmError: "the dialog is gone",
  });

  await host.call("peek", { path: "/a" });

  assert.deepEqual(host.entries, [
    { customType: "pi-permissions:error", data: { message: "the dialog is gone" } },
  ]);
});

test("a session that is not persisted keeps no record and throws nothing", async () => {
  const host = await startExtension({ settings: DENY_THE_DOTFILE, persisted: false });

  assert.equal((await host.call("peek", { path: "/project/.env" }))?.block, true);
  assert.equal(await host.call("peek", { path: "/project/a.ts" }), undefined);

  assert.deepEqual(host.entries, []);
});
