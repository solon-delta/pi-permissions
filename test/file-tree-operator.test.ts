import assert from "node:assert/strict";
import { homedir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { notificationsOfType, startExtension } from "./harness.ts";

const TREE_TOOLS = ["grep", "find", "ls"] as const;

/** A policy that denies one tree and allows everything else. */
function denyTree(pattern: string): string {
  return `{
    "defaultDecision": "allow",
    "rules": { "deny": [{ "tool": "grep", "pattern": "${pattern}", "message": "denied" }] }
  }`;
}

test("a deny on a tree also catches a search of a directory above it", async () => {
  const host = await startExtension({ settings: denyTree("~/.aws/**") });

  for (const path of ["~", homedir(), "~/.aws", "~/.aws/credentials", "/"]) {
    assert.deepEqual(
      await host.call("grep", { path }),
      { block: true, reason: "Permission System: denied" },
      path,
    );
  }
});

test("the three tree tools carry the operator, and the path tools do not", async () => {
  const host = await startExtension({
    settings: `{
      "defaultDecision": "allow",
      "rules": {
        "deny": [{ "tool": "grep|find|ls|read", "pattern": "~/.aws/**", "message": "denied" }]
      }
    }`,
  });

  for (const toolName of TREE_TOOLS) {
    assert.deepEqual(await host.call(toolName, { path: "~" }), {
      block: true,
      reason: "Permission System: denied",
    });
  }
  // The `read` tool names one file, so the directory above it stays readable.
  assert.equal(await host.call("read", { path: "~" }), undefined);
});

test("a pattern on the working directory keeps the single test", async () => {
  const host = await startExtension({ settings: denyTree("**/.env*") });

  // A search of the project is the normal case, so the containment test is off.
  assert.equal(await host.call("grep", { path: host.cwd }), undefined);
  assert.equal(await host.call("grep", { path: "src" }), undefined);
  // The pattern itself still matches the file it names.
  assert.deepEqual(await host.call("grep", { path: ".env" }), {
    block: true,
    reason: "Permission System: denied",
  });
});

test("an allow on a tree matches the call path by the pattern alone", async () => {
  const host = await startExtension({
    settings: `{ "rules": { "allow": [{ "tool": "grep", "pattern": "src/**" }] } }`,
    hasUI: true,
    answer: false,
  });

  assert.equal(await host.call("grep", { path: "src/lib" }), undefined);
  // The project root holds more than `src`, so the allow rule misses it.
  const result = await host.call("grep", { path: host.cwd });
  assert.equal(result?.block, true);
  assert.equal(host.confirms.length, 1);
});

test("a tree call that names no path is checked against the working directory", async () => {
  const host = await startExtension({
    settings: `{
      "defaultDecision": "allow",
      "rules": { "deny": [{ "tool": "grep", "pattern": "**", "message": "denied" }] }
    }`,
  });

  assert.deepEqual(await host.call("grep", {}), {
    block: true,
    reason: "Permission System: denied",
  });
  // The human has no tool entry to correct here, so the call warns not.
  assert.deepEqual(notificationsOfType(host.notifications, "warning"), []);
});

test("a tree call whose path holds no string yields no value", async () => {
  const host = await startExtension({ settings: denyTree("~/.aws/**") });

  // A number is no path, so it becomes no working directory either.
  assert.equal(await host.call("grep", { path: 5 }), undefined);
});

test("a settings file may name the operator for a custom tool", async () => {
  const host = await startExtension({
    settings: `{
      "defaultDecision": "allow",
      "tools": { "search": { "arg": "root", "operator": "file_tree" } },
      "rules": { "deny": [{ "tool": "search", "pattern": "~/.ssh/**", "message": "denied" }] }
    }`,
  });

  assert.deepEqual(await host.call("search", { root: homedir() }), {
    block: true,
    reason: "Permission System: denied",
  });
});

test("the shipped policy allows a search of the project and denies one of the home directory", async () => {
  const host = await startExtension({ hasUI: true, answer: false });
  await host.sessionStart();

  assert.equal(await host.call("grep", { path: host.cwd }), undefined);
  assert.equal(await host.call("grep", { path: join(host.cwd, "src") }), undefined);
  assert.deepEqual(await host.call("grep", { path: "~" }), {
    block: true,
    reason: "Permission System: a credential path is out of scope",
  });
});
