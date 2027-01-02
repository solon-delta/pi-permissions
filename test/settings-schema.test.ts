import assert from "node:assert/strict";
import { test } from "node:test";
import { startExtension } from "./harness.ts";

const BAD_FILES: readonly (readonly [string, string])[] = [
  ["an unknown top-level key", `{ "rulez": {} }`],
  ["an unknown rule key", `{ "rules": { "deny": [{ "tool": "peek", "decision": "deny" }] } }`],
  [
    "an unknown tool entry key",
    `{ "tools": { "peek": { "arg": "path", "operator": "glob", "extra": 1 } } }`,
  ],
  ["an unknown block name", `{ "rules": { "warn": [] } }`],
  ["a missing tool field", `{ "rules": { "deny": [{ "pattern": "**" }] } }`],
  ["a wrong type", `{ "rules": { "deny": [{ "tool": 7 }] } }`],
  ["a bad decision word", `{ "defaultDecision": "maybe" }`],
  ["a bad operator", `{ "tools": { "peek": { "arg": "path", "operator": "regex" } } }`],
  ["broken json", `{ "tools": }`],
  [
    "a built-in tool name in the tools section",
    `{ "tools": { "read": { "arg": "path", "operator": "glob" } } }`,
  ],
];

for (const [name, settings] of BAD_FILES) {
  test(`${name} blocks every call`, async () => {
    const host = await startExtension({ settings, hasUI: true, answer: true });

    const first = await host.call("peek", { path: "/a" });
    const second = await host.call("peek", { path: "/b" });

    assert.equal(first?.block, true);
    assert.equal(second?.block, true);
    assert.match(first?.reason ?? "", /pi-permissions\.json/);
    // A fault in the file leaves the agent loop running.
    assert.equal(first?.terminate, false);
  });
}

test("a valid file holds every top-level key", async () => {
  const host = await startExtension({
    settings: `{
      "tools": { "peek": { "arg": "path", "operator": "glob" } },
      "rules": { "deny": [], "ask": [], "allow": [{ "tool": "peek", "pattern": "**" }] },
      "defaultDecision": "deny"
    }`,
  });

  assert.equal(await host.call("peek", { path: "/a" }), undefined);
});

test("an old file that holds the verbosity key loads, and the key changes nothing", async () => {
  const host = await startExtension({
    settings: `{
      "tools": { "peek": { "arg": "path", "operator": "glob" } },
      "rules": { "allow": [{ "tool": "peek", "pattern": "**" }] },
      "verbosity": "loud"
    }`,
  });

  assert.equal(await host.call("peek", { path: "/a" }), undefined);
});

test("an unknown key still fails to load, and the error names the key", async () => {
  const host = await startExtension({
    settings: `{ "tools": { "peek": { "arg": "path", "operator": "glob" } }, "verbosirty": "x" }`,
  });

  const result = await host.call("peek", { path: "/a" });

  assert.equal(result?.block, true);
  assert.match(result?.reason ?? "", /verbosirty/);
});

test("an uncompilable tool regex blocks the call", async () => {
  const host = await startExtension({
    settings: `{
      "tools": { "peek": { "arg": "path", "operator": "glob" } },
      "rules": { "deny": [{ "tool": "peek(" }] }
    }`,
  });

  const result = await host.call("peek", { path: "/a" });

  assert.equal(result?.block, true);
  assert.equal(result?.terminate, false);
});
