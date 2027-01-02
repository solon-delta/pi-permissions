import assert from "node:assert/strict";
import { test } from "node:test";
import { startExtension } from "./harness.ts";

/** A file that sends every `peek` call to the ask dialog. */
const ASKS_EVERY_CALL = `{
  "tools": { "peek": { "arg": "path", "operator": "glob" } },
  "rules": { "ask": [{ "tool": "peek", "pattern": "**" }] }
}`;

/**
 * An ask rule on the dotfile, and a broader allow rule after it. The allow
 * rule runs only if the walk continues past the ask rule.
 */
function askThenBroaderAllow(defaultDecision: string): string {
  return `{
    "tools": { "peek": { "arg": "path", "operator": "glob" } },
    "defaultDecision": "${defaultDecision}",
    "rules": {
      "ask": [{ "tool": "peek", "pattern": "**/.env" }],
      "allow": [{ "tool": "peek", "pattern": "**" }]
    }
  }`;
}

test("a matched ask rule opens a dialog and names the tool", async () => {
  const host = await startExtension({ settings: ASKS_EVERY_CALL, hasUI: true, answer: true });

  await host.call("peek", { path: "/project/a.ts" });

  assert.equal(host.confirms.length, 1);
  assert.match(host.confirms[0] ?? "", /peek/);
  assert.match(host.confirms[0] ?? "", /\/project\/a\.ts/);
});

test("a yes answer runs the call and a no answer blocks it", async () => {
  const allowed = await startExtension({ settings: ASKS_EVERY_CALL, hasUI: true, answer: true });
  const refused = await startExtension({ settings: ASKS_EVERY_CALL, hasUI: true, answer: false });

  assert.equal(await allowed.call("peek", { path: "/project/a.ts" }), undefined);

  const result = await refused.call("peek", { path: "/project/a.ts" });

  assert.equal(result?.block, true);
  assert.equal(result?.reason, "Permission System: the human denied this call in the dialog");
});

test("a no answer appends the message of the ask rule", async () => {
  const host = await startExtension({
    settings: `{
      "tools": { "peek": { "arg": "path", "operator": "glob" } },
      "rules": { "ask": [{ "tool": "peek", "pattern": "**", "message": "check the path" }] }
    }`,
    hasUI: true,
    answer: false,
  });

  const result = await host.call("peek", { path: "/project/a.ts" });

  assert.equal(
    result?.reason,
    "Permission System: the human denied this call in the dialog: check the path",
  );
});

test("the answer covers one call only, so a later identical call asks again", async () => {
  const host = await startExtension({ settings: ASKS_EVERY_CALL, hasUI: true, answer: true });

  assert.equal(await host.call("peek", { path: "/project/a.ts" }), undefined);
  assert.equal(await host.call("peek", { path: "/project/a.ts" }), undefined);

  assert.equal(host.confirms.length, 2);
});

test("a no answer covers one call only, so a later identical call asks again", async () => {
  const host = await startExtension({ settings: ASKS_EVERY_CALL, hasUI: true, answer: false });

  assert.equal((await host.call("peek", { path: "/project/a.ts" }))?.block, true);
  assert.equal((await host.call("peek", { path: "/project/a.ts" }))?.block, true);

  assert.equal(host.confirms.length, 2);
});

test("a matched ask rule with no UI takes the default decision and opens no dialog", async () => {
  const denied = await startExtension({ settings: askThenBroaderAllow("deny"), hasUI: false });
  const allowed = await startExtension({ settings: askThenBroaderAllow("allow"), hasUI: false });

  assert.equal((await denied.call("peek", { path: "/project/.env" }))?.block, true);
  assert.equal(await allowed.call("peek", { path: "/project/.env" }), undefined);
  assert.deepEqual(denied.confirms, []);
  assert.deepEqual(allowed.confirms, []);
  assert.equal(
    (await denied.call("peek", { path: "/project/.env" }))?.reason,
    "Permission System: no dialog was available, so the default decision denied this call",
  );
});

test("a broader allow rule after the ask rule never runs with no UI", async () => {
  const host = await startExtension({ settings: askThenBroaderAllow("deny"), hasUI: false });

  // The allow rule matches this call, and the ask rule stops the walk before
  // it. So the default decision of deny stands.
  const asked = await host.call("peek", { path: "/project/.env" });
  // The same file allows a call the ask rule misses, which proves the allow
  // rule is live and the ask rule alone blocked the call above.
  const unasked = await host.call("peek", { path: "/project/a.ts" });

  assert.equal(asked?.block, true);
  assert.equal(unasked, undefined);
});

test("a default decision of ask with no UI resolves to deny", async () => {
  const host = await startExtension({
    settings: `{
      "tools": { "peek": { "arg": "path", "operator": "glob" } },
      "defaultDecision": "ask"
    }`,
    hasUI: false,
  });

  const result = await host.call("peek", { path: "/project/a.ts" });

  assert.equal(result?.block, true);
  assert.equal(
    result?.reason,
    "Permission System: no dialog was available, so the default decision denied this call",
  );
  assert.deepEqual(host.confirms, []);
});

test("an ask sends no notification, and the dialog is the only display", async () => {
  const withUI = await startExtension({ settings: ASKS_EVERY_CALL, hasUI: true, answer: true });
  const headless = await startExtension({ settings: ASKS_EVERY_CALL, hasUI: false });

  await withUI.call("peek", { path: "/project/a.ts" });
  await headless.call("peek", { path: "/project/a.ts" });

  assert.equal(withUI.confirms.length, 1);
  assert.deepEqual(withUI.notifications, []);
  assert.deepEqual(headless.confirms, []);
  assert.deepEqual(headless.notifications, []);
});

test("no notification reaches the human on allow and none on deny", async () => {
  const settings = `{
    "tools": { "peek": { "arg": "path", "operator": "glob" } },
    "rules": {
      "allow": [{ "tool": "peek", "pattern": "**/*.ts" }],
      "deny": [{ "tool": "peek", "pattern": "**/.env" }]
    }
  }`;
  const withUI = await startExtension({ settings, hasUI: true, answer: true });
  const headless = await startExtension({ settings, hasUI: false });

  for (const host of [withUI, headless]) {
    assert.equal(await host.call("peek", { path: "/project/a.ts" }), undefined);
    assert.equal((await host.call("peek", { path: "/project/.env" }))?.block, true);
    assert.deepEqual(host.notifications, []);
  }
});
