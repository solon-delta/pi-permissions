import assert from "node:assert/strict";
import { symlinkSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { startExtension } from "./harness.ts";

const PATH_TOOLS = ["read", "edit", "write", "grep", "find", "ls"] as const;

function denyPath(pattern: string): string {
  return `{ "rules": { "deny": [{ "tool": "read", "pattern": "${pattern}", "message": "denied" }] } }`;
}

test("a deny on a project pattern catches every spelling of one file", async () => {
  const host = await startExtension({ settings: denyPath("**/.env") });

  for (const path of [".env", "./.env", "src/../.env", `${host.cwd}/.env`]) {
    assert.deepEqual(
      await host.call("read", { path }),
      { block: true, reason: "Permission System: denied" },
      path,
    );
  }
});

test("the six built-in path tools are in scope with no tools section", async () => {
  const host = await startExtension({
    settings: `{ "rules": { "deny": [{ "tool": ".*", "message": "off" }] } }`,
  });

  for (const toolName of PATH_TOOLS) {
    assert.deepEqual(await host.call(toolName, { path: "/a" }), {
      block: true,
      reason: "Permission System: off",
    });
  }
});

test("a leading tilde in a pattern and in a value means the home directory", async () => {
  const host = await startExtension({ settings: denyPath("~/.ssh/**") });

  for (const path of ["~/.ssh/id_rsa", join(homedir(), ".ssh/id_rsa")]) {
    assert.deepEqual(
      await host.call("read", { path }),
      { block: true, reason: "Permission System: denied" },
      path,
    );
  }
});

test("a deny on the project catches a dotfile and a dot directory", async () => {
  const host = await startExtension({ settings: denyPath("**") });

  for (const path of [".env", ".ssh/id_rsa", ".git/config"]) {
    assert.deepEqual(
      await host.call("read", { path }),
      { block: true, reason: "Permission System: denied" },
      path,
    );
  }
});

test("a slash stays a separator, so a star covers one segment only", async () => {
  const host = await startExtension({ settings: denyPath("*"), hasUI: true, answer: true });

  assert.deepEqual(await host.call("read", { path: "a.ts" }), {
    block: true,
    reason: "Permission System: denied",
  });
  assert.equal(await host.call("read", { path: "src/a.ts" }), undefined);
});

test("a path rule reads no filesystem and walks no symlink", async () => {
  const outside = await startExtension({
    settings: `{
      "defaultDecision": "allow",
      "rules": { "deny": [{ "tool": "read", "pattern": "/etc/**", "message": "denied" }] }
    }`,
  });
  const inside = await startExtension({ settings: denyPath("**") });
  symlinkSync("/etc", join(outside.cwd, "link"));
  symlinkSync("/etc", join(inside.cwd, "link"));

  // The lexical path of a symlink stays inside the project, so the rule on the
  // project matches and the rule on the link target does not.
  assert.equal(await outside.call("read", { path: "link/passwd" }), undefined);
  assert.deepEqual(await inside.call("read", { path: "link/passwd" }), {
    block: true,
    reason: "Permission System: denied",
  });
  // The path need not exist, because no rule touches the disk.
  assert.deepEqual(await inside.call("read", { path: "absent/file.txt" }), {
    block: true,
    reason: "Permission System: denied",
  });
});

test("a powershell call has no entry, so it takes the default decision", async () => {
  const host = await startExtension({
    hasUI: true,
    answer: false,
    settings: `{ "rules": { "allow": [{ "tool": ".*" }] } }`,
  });

  const result = await host.call("powershell", { command: "Get-Content .env" });

  assert.equal(result?.block, true);
  assert.equal(host.confirms.length, 1);
});
