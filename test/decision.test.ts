import assert from "node:assert/strict";
import { test } from "node:test";
import { startExtension } from "./harness.ts";

const READ_TOOL = JSON.stringify({
  tools: { peek: { arg: "path", operator: "glob" } },
});

function settingsWith(rules: string): string {
  return `{ "tools": { "peek": { "arg": "path", "operator": "glob" } }, "rules": ${rules} }`;
}

test("a deny rule blocks the call and hands the rule message to the host", async () => {
  const host = await startExtension({
    settings: settingsWith(
      `{ "deny": [{ "tool": "peek", "pattern": "**/.env", "message": "no secrets" }] }`,
    ),
  });

  const result = await host.call("peek", { path: "/project/.env" });

  assert.deepEqual(result, { block: true, reason: "Permission System: no secrets" });
});

test("a deny rule with no message blocks with a reason that names the tool", async () => {
  const host = await startExtension({
    settings: settingsWith(`{ "deny": [{ "tool": "peek", "pattern": "**/.env" }] }`),
  });

  const result = await host.call("peek", { path: "/project/.env" });

  assert.equal(result?.block, true);
  assert.match(result?.reason ?? "", /^Permission System: /);
  assert.match(result?.reason ?? "", /peek/);
});

test("an allow rule returns no block", async () => {
  const host = await startExtension({
    settings: settingsWith(`{ "allow": [{ "tool": "peek", "pattern": "**/*.ts" }] }`),
  });

  const result = await host.call("peek", { path: "/project/src/index.ts" });

  assert.equal(result, undefined);
});

test("the deny block wins over the ask block and the allow block", async () => {
  const host = await startExtension({
    hasUI: true,
    answer: true,
    settings: settingsWith(`{
      "allow": [{ "tool": "peek", "pattern": "**" }],
      "ask": [{ "tool": "peek", "pattern": "**" }],
      "deny": [{ "tool": "peek", "pattern": "**", "message": "denied" }]
    }`),
  });

  const result = await host.call("peek", { path: "/project/a.ts" });

  assert.deepEqual(result, { block: true, reason: "Permission System: denied" });
  assert.deepEqual(host.confirms, []);
});

test("the ask block wins over the allow block", async () => {
  const host = await startExtension({
    hasUI: true,
    answer: false,
    settings: settingsWith(`{
      "allow": [{ "tool": "peek", "pattern": "**" }],
      "ask": [{ "tool": "peek", "pattern": "**" }]
    }`),
  });

  const result = await host.call("peek", { path: "/project/a.ts" });

  assert.equal(result?.block, true);
  assert.equal(host.confirms.length, 1);
});

test("order inside a block changes no outcome", async () => {
  const narrowFirst = await startExtension({
    settings: settingsWith(`{ "deny": [
      { "tool": "peek", "pattern": "**/.env", "message": "narrow" },
      { "tool": "peek", "pattern": "**", "message": "broad" }
    ] }`),
  });
  const broadFirst = await startExtension({
    settings: settingsWith(`{ "deny": [
      { "tool": "peek", "pattern": "**", "message": "broad" },
      { "tool": "peek", "pattern": "**/.env", "message": "narrow" }
    ] }`),
  });

  // Both rules match, so the two files differ only in which message the reason
  // names. The decision is deny either way.
  const first = await narrowFirst.call("peek", { path: "/project/.env" });
  const second = await broadFirst.call("peek", { path: "/project/.env" });

  assert.equal(first?.block, true);
  assert.equal(second?.block, true);
  assert.equal(first?.reason, "Permission System: narrow");
  assert.equal(second?.reason, "Permission System: broad");
});

test("a rule with no pattern matches every call of the tool", async () => {
  const host = await startExtension({
    settings: settingsWith(`{ "allow": [{ "tool": "peek" }] }`),
  });

  assert.equal(await host.call("peek", { path: "/project/.env" }), undefined);
  assert.equal(await host.call("peek", { path: "/elsewhere/deep/file.bin" }), undefined);
});

test("a tool field is a regex, so one rule covers several tools", async () => {
  const host = await startExtension({
    settings: `{
      "tools": {
        "peek": { "arg": "path", "operator": "glob" },
        "scan": { "arg": "path", "operator": "glob" }
      },
      "rules": { "deny": [{ "tool": "peek|scan", "message": "both tools" }] }
    }`,
  });

  assert.deepEqual(await host.call("peek", { path: "/a" }), {
    block: true,
    reason: "Permission System: both tools",
  });
  assert.deepEqual(await host.call("scan", { path: "/a" }), {
    block: true,
    reason: "Permission System: both tools",
  });
});

test("a tool regex does not match a longer tool name", async () => {
  const host = await startExtension({
    hasUI: true,
    answer: true,
    settings: `{
      "tools": { "peeker": { "arg": "path", "operator": "glob" } },
      "rules": { "deny": [{ "tool": "peek" }] }
    }`,
  });

  assert.equal(await host.call("peeker", { path: "/a" }), undefined);
  assert.equal(host.confirms.length, 1);
});

test("a dotfile matches a glob pattern", async () => {
  const host = await startExtension({
    settings: settingsWith(
      `{ "deny": [{ "tool": "peek", "pattern": "/project/*", "message": "inside" }] }`,
    ),
  });

  assert.deepEqual(await host.call("peek", { path: "/project/.env" }), {
    block: true,
    reason: "Permission System: inside",
  });
});

test("an unmatched call takes the default decision, which ships as ask", async () => {
  const allowed = await startExtension({ settings: READ_TOOL, hasUI: true, answer: true });
  const refused = await startExtension({ settings: READ_TOOL, hasUI: true, answer: false });

  assert.equal(await allowed.call("peek", { path: "/a" }), undefined);
  assert.equal(allowed.confirms.length, 1);
  assert.equal((await refused.call("peek", { path: "/a" }))?.block, true);
});

test("a file default decision replaces ask", async () => {
  const host = await startExtension({
    hasUI: true,
    settings: `{
      "tools": { "peek": { "arg": "path", "operator": "glob" } },
      "defaultDecision": "allow"
    }`,
  });

  assert.equal(await host.call("peek", { path: "/a" }), undefined);
  assert.deepEqual(host.confirms, []);
});

test("a missing file, an empty object, and an empty block behave the same way", async () => {
  const results = [];
  for (const settings of [undefined, "{}", `{ "rules": { "deny": [] } }`]) {
    const host = await startExtension({ settings, hasUI: true, answer: false });
    results.push(await host.call("peek", { path: "/a" }));
  }

  assert.equal(results.length, 3);
  for (const result of results) assert.equal(result?.block, true);
});

test("a tool with no entry takes the default decision", async () => {
  const host = await startExtension({
    hasUI: true,
    answer: false,
    settings: settingsWith(`{ "allow": [{ "tool": ".*" }] }`),
  });

  const result = await host.call("unregistered", { path: "/a" });

  assert.equal(result?.block, true);
});

test("a non-string value and an absent argument match no pattern rule", async () => {
  const host = await startExtension({
    hasUI: true,
    answer: false,
    settings: settingsWith(`{ "allow": [{ "tool": "peek", "pattern": "**" }] }`),
  });

  assert.equal((await host.call("peek", { path: 7 }))?.block, true);
  assert.equal((await host.call("peek", { other: "/a" }))?.block, true);
});

test("a rule with no pattern still matches a call whose argument is absent", async () => {
  const host = await startExtension({
    settings: settingsWith(`{ "deny": [{ "tool": "peek", "message": "the tool is off" }] }`),
  });

  assert.deepEqual(await host.call("peek", { other: "/a" }), {
    block: true,
    reason: "Permission System: the tool is off",
  });
});

test("an ask rule with no UI takes the default decision", async () => {
  const host = await startExtension({
    hasUI: false,
    settings: `{
      "tools": { "peek": { "arg": "path", "operator": "glob" } },
      "defaultDecision": "allow",
      "rules": { "ask": [{ "tool": "peek" }] }
    }`,
  });

  assert.equal(await host.call("peek", { path: "/a" }), undefined);
});

test("an ask default with no UI denies", async () => {
  const host = await startExtension({ settings: READ_TOOL, hasUI: false });

  assert.equal((await host.call("peek", { path: "/a" }))?.block, true);
});

test("the handler changes no event input", async () => {
  const host = await startExtension({
    settings: settingsWith(`{ "deny": [{ "tool": "peek", "pattern": "**" }] }`),
  });
  const input = { path: "/project/.env" };

  await host.call("peek", input);

  assert.deepEqual(input, { path: "/project/.env" });
});
