import assert from "node:assert/strict";
import { test } from "node:test";
import { startExtension } from "./harness.ts";

test("a trusted project file widens the allow group", async () => {
  const host = await startExtension({
    projectTrusted: true,
    settings: `{ "defaultDecision": "deny" }`,
    projectSettings: `{ "rules": { "allow": [{ "tool": "bash", "pattern": "make *" }] } }`,
  });

  assert.equal(await host.call("bash", { command: "make test" }), undefined);
});

test("each decision group concatenates across the two files", async () => {
  const host = await startExtension({
    projectTrusted: true,
    settings: `{ "rules": { "deny": [{ "tool": "read", "pattern": "**/.env", "message": "no env" }] } }`,
    projectSettings: `{ "rules": { "deny": [{ "tool": "read", "pattern": "**/*.pem", "message": "no key" }] } }`,
  });

  assert.deepEqual(await host.call("read", { path: ".env" }), {
    block: true,
    reason: "Permission System: no env",
  });
  assert.deepEqual(await host.call("read", { path: "id.pem" }), {
    block: true,
    reason: "Permission System: no key",
  });
});

test("a user deny beats a project allow", async () => {
  const host = await startExtension({
    projectTrusted: true,
    settings: `{ "rules": { "deny": [{ "tool": "bash", "pattern": "make deploy", "message": "not from here" }] } }`,
    projectSettings: `{ "rules": { "allow": [{ "tool": "bash", "pattern": "make *" }] } }`,
  });

  assert.deepEqual(await host.call("bash", { command: "make deploy" }), {
    block: true,
    reason: "Permission System: not from here",
  });
});

test("the tools sections take a union by key", async () => {
  const host = await startExtension({
    projectTrusted: true,
    settings: `{
      "tools": { "peek": { "arg": "path", "operator": "path" } },
      "rules": { "deny": [
        { "tool": "peek", "pattern": "**/.env", "message": "no env" },
        { "tool": "scan", "pattern": "**/.env", "message": "no env either" }
      ] }
    }`,
    projectSettings: `{ "tools": { "scan": { "arg": "target", "operator": "path" } } }`,
  });

  assert.deepEqual(await host.call("peek", { path: ".env" }), {
    block: true,
    reason: "Permission System: no env",
  });
  assert.deepEqual(await host.call("scan", { target: ".env" }), {
    block: true,
    reason: "Permission System: no env either",
  });
});

test("the user file wins a tools collision, and the collision warns", async () => {
  const host = await startExtension({
    projectTrusted: true,
    settings: `{
      "tools": { "scan": { "arg": "path", "operator": "path" } },
      "rules": { "deny": [{ "tool": "scan", "pattern": "**/.env", "message": "no env" }] }
    }`,
    projectSettings: `{ "tools": { "scan": { "arg": "target", "operator": "path" } } }`,
  });

  await host.sessionStart();

  assert.equal(host.notifications.length, 1);
  assert.match(host.notifications[0] ?? "", /^warning: /);
  assert.match(host.notifications[0] ?? "", /scan/);

  // The user entry names `path`, so the call that names `target` misses the
  // rule and takes the default decision.
  assert.deepEqual(await host.call("scan", { path: ".env" }), {
    block: true,
    reason: "Permission System: no env",
  });
});

test("an untrusted project file is never read", async () => {
  const host = await startExtension({
    projectTrusted: false,
    settings: `{ "rules": { "allow": [{ "tool": "read" }] } }`,
    projectSettings: `{ "nonsense": true }`,
  });

  await host.sessionStart();

  assert.deepEqual(host.notifications, []);
  assert.equal(await host.call("read", { path: "/a" }), undefined);
});

test("a project file that names defaultDecision fails to load", async () => {
  const host = await startExtension({
    projectTrusted: true,
    projectSettings: `{ "defaultDecision": "allow" }`,
  });

  const result = await host.call("read", { path: "/a" });

  assert.equal(result?.block, true);
  assert.match(result?.reason ?? "", /defaultDecision/);
});

test("a project file that names the old verbosity key loads, and the key changes nothing", async () => {
  const host = await startExtension({
    projectTrusted: true,
    settings: `{ "rules": { "allow": [{ "tool": "read" }] } }`,
    projectSettings: `{ "verbosity": "quiet" }`,
  });

  await host.sessionStart();

  assert.deepEqual(host.notifications, []);
  assert.equal(await host.call("read", { path: "/a" }), undefined);
});
