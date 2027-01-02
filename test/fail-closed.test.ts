import assert from "node:assert/strict";
import { test } from "node:test";
import { notificationsOfType, startExtension } from "./harness.ts";

/** A file that sends every `peek` call to the ask dialog. */
const ASKS_EVERY_CALL = `{
  "tools": { "peek": { "arg": "path", "operator": "glob" } },
  "rules": { "ask": [{ "tool": "peek" }] }
}`;

test("the host dispatch lets a thrown handler through", async () => {
  // The record append fails here, and it fails again inside the catch. So the
  // error leaves the handler.
  const host = await startExtension({
    settings: `{ "rules": { "allow": [{ "tool": "bash", "pattern": "**" }] } }`,
    appendError: "the record is gone",
  });

  // pi catches nothing around a tool_call handler. The agent reads the throw as
  // a failed call, so the tool never runs.
  await assert.rejects(host.call("bash", { command: "ls" }), /the record is gone/);
});

test("a thrown host call blocks, terminates, and notifies the human", async () => {
  const host = await startExtension({
    settings: ASKS_EVERY_CALL,
    hasUI: true,
    confirmError: "the dialog is gone",
  });

  const result = await host.call("peek", { path: "/a" });

  assert.equal(result?.block, true);
  assert.equal(result?.terminate, true);
  assert.equal(notificationsOfType(host.notifications, "error").length, 1);
  assert.match(notificationsOfType(host.notifications, "error")[0] ?? "", /the dialog is gone/);
  // A crash is no refusal, so the wording says so. The notification names the
  // system for the human, and the reason carries the prefix for the model.
  assert.match(
    result?.reason ?? "",
    /^Permission System: an error blocked this call, not a refusal: /,
  );
  assert.doesNotMatch(result?.reason ?? "", /pi-permissions/);
});

test("a broken file blocks every call and notifies every time", async () => {
  const host = await startExtension({ settings: `{ "tools": }`, hasUI: true, answer: true });

  const first = await host.call("peek", { path: "/a" });
  const second = await host.call("peek", { path: "/b" });

  assert.equal(first?.block, true);
  assert.equal(second?.block, true);
  // A fault in the file is the human's to fix, so the loop keeps running.
  assert.equal(first?.terminate, false);
  assert.match(
    first?.reason ?? "",
    /^Permission System: an error blocked this call, not a refusal: /,
  );
  assert.match(first?.reason ?? "", /pi-permissions\.json/);
  assert.match(first?.reason ?? "", /JSON/);
  assert.equal(host.notifications.length, 2);
});

test("one bad rule rejects the whole file, so a valid allow rule does not apply", async () => {
  const host = await startExtension({
    settings: `{
      "tools": { "peek": { "arg": "path", "operator": "glob" } },
      "rules": { "allow": [{ "tool": "peek", "pattern": "**" }], "deny": [{ "tool": 7 }] }
    }`,
  });

  const result = await host.call("peek", { path: "/a" });

  assert.equal(result?.block, true);
});

test("an unknown key names its path in the reason", async () => {
  const host = await startExtension({
    settings: `{ "rules": { "deny": [{ "tool": "peek", "decision": "deny" }] } }`,
  });

  const result = await host.call("peek", { path: "/a" });

  assert.match(result?.reason ?? "", /rules\/deny\/0\/decision/);
});
