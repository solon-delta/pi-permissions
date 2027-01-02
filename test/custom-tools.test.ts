import assert from "node:assert/strict";
import { test } from "node:test";
import { notificationsOfType, startExtension } from "./harness.ts";

const TWO_TOOLS = JSON.stringify({
  tools: {
    peek: { arg: "path", operator: "glob" },
    scan: { arg: "target", operator: "glob" },
  },
});

test("a rule decides calls of a custom tool", async () => {
  const host = await startExtension({
    settings: `{
      "tools": { "scan": { "arg": "target", "operator": "path" } },
      "rules": { "deny": [{ "tool": "scan", "pattern": "**/.env", "message": "no secrets" }] }
    }`,
  });

  const result = await host.call("scan", { target: ".env" });

  assert.deepEqual(result, { block: true, reason: "Permission System: no secrets" });
});

test("a tools key that names a built-in tool is a load error", async () => {
  const host = await startExtension({
    settings: `{ "tools": { "bash": { "arg": "command", "operator": "glob" } } }`,
  });

  const result = await host.call("read", { path: "/a" });

  assert.equal(result?.block, true);
  assert.match(result?.reason ?? "", /tools\.bash/);
});

test("a call in scope with no declared argument warns once per tool per session", async () => {
  const host = await startExtension({ settings: TWO_TOOLS, hasUI: true, answer: true });

  await host.call("peek", { other: "/a" });
  await host.call("peek", { other: "/b" });

  assert.equal(notificationsOfType(host.notifications, "warning").length, 1);
  assert.match(notificationsOfType(host.notifications, "warning")[0] ?? "", /peek/);
  assert.match(notificationsOfType(host.notifications, "warning")[0] ?? "", /path/);

  // The count is per tool, so a second tool states its own missing argument.
  await host.call("scan", { other: "/c" });

  assert.equal(notificationsOfType(host.notifications, "warning").length, 2);
  assert.match(notificationsOfType(host.notifications, "warning")[1] ?? "", /scan/);
});

test("a call that carries its declared argument warns not", async () => {
  const host = await startExtension({ settings: TWO_TOOLS, hasUI: true, answer: true });

  await host.call("peek", { path: "/a" });
  await host.call("unregistered", { other: "/a" });

  assert.deepEqual(notificationsOfType(host.notifications, "warning"), []);
});

test("a non-string argument misses every rule and warns not", async () => {
  const host = await startExtension({
    settings: `{
      "tools": { "peek": { "arg": "path", "operator": "glob" } },
      "defaultDecision": "deny",
      "rules": { "allow": [{ "tool": "peek", "pattern": "**" }] }
    }`,
  });

  const result = await host.call("peek", { path: 42 });

  // A number is no missing argument, so the human has no tools entry to fix.
  assert.equal(result?.block, true);
  assert.deepEqual(notificationsOfType(host.notifications, "warning"), []);
});

test("a rule tool regex that matches no tool in scope warns at session start", async () => {
  const host = await startExtension({
    settings: `{
      "tools": { "peek": { "arg": "path", "operator": "glob" } },
      "rules": { "deny": [{ "tool": "peeek", "pattern": "**" }] }
    }`,
  });

  await host.sessionStart();

  assert.equal(host.notifications.length, 1);
  assert.match(host.notifications[0] ?? "", /^warning: /);
  assert.match(host.notifications[0] ?? "", /peeek/);
});

test("a rule tool regex that matches a tool in scope warns not", async () => {
  const host = await startExtension({
    settings: `{
      "tools": { "peek": { "arg": "path", "operator": "glob" } },
      "rules": { "deny": [{ "tool": "peek|bash", "pattern": "**" }, { "tool": "read" }] }
    }`,
  });

  await host.sessionStart();

  assert.deepEqual(host.notifications, []);
});

test("a warning leaves the permission system running", async () => {
  const host = await startExtension({
    settings: `{ "rules": { "deny": [
      { "tool": "peeek", "pattern": "**" },
      { "tool": "read", "pattern": "**/.env", "message": "no secrets" }
    ] } }`,
  });

  await host.sessionStart();

  assert.equal(host.notifications.length, 1);
  assert.deepEqual(await host.call("read", { path: ".env" }), {
    block: true,
    reason: "Permission System: no secrets",
  });
});
