import assert from "node:assert/strict";
import { test } from "node:test";
import { startExtension } from "./harness.ts";

/** A file that denies one command and allows every other bash call. */
const DENY_THE_REMOVE = `{
  "rules": {
    "deny": [{ "tool": "bash", "pattern": "rm *", "message": "no removal" }],
    "allow": [{ "tool": "bash", "pattern": "**" }]
  }
}`;

/** A file that asks about every `peek` call and allows every bash call. */
function askAboutPeek(verbosity: string): string {
  return `{
    "tools": { "peek": { "arg": "path", "operator": "glob" } },
    "verbosity": "${verbosity}",
    "rules": {
      "ask": [{ "tool": "peek", "pattern": "**" }],
      "allow": [{ "tool": "bash", "pattern": "**" }]
    }
  }`;
}

test("a deny line holds the decision word, the tool name, and the message", async () => {
  const host = await startExtension({ settings: DENY_THE_REMOVE });

  await host.call("bash", { command: "rm -rf build" });

  assert.deepEqual(host.transcript(), ["pi-permissions deny bash: no removal"]);
});

test("a rule with no message shows no message", async () => {
  const host = await startExtension({
    settings: `{ "rules": { "deny": [{ "tool": "bash", "pattern": "rm *" }] } }`,
  });

  await host.call("bash", { command: "rm -rf build" });

  assert.deepEqual(host.transcript(), ["pi-permissions deny bash"]);
});

test("an expanded line adds the rule tool regex and the pattern", async () => {
  const host = await startExtension({
    settings: `{
      "rules": {
        "deny": [{ "tool": "bash|peek", "pattern": "rm *", "message": "no removal" }]
      }
    }`,
  });

  await host.call("bash", { command: "rm -rf build" });

  assert.deepEqual(host.transcript(true), [
    `pi-permissions deny bash: no removal (tool "bash|peek", pattern "rm *")`,
  ]);
});

test("a line never repeats the tool call", async () => {
  const host = await startExtension({ settings: DENY_THE_REMOVE });

  await host.call("bash", { command: "rm -rf build" });

  // The transcript already shows the call above the line, so the matched
  // snippet rides in the record only.
  for (const line of [...host.transcript(), ...host.transcript(true)]) {
    assert.doesNotMatch(line, /rm -rf build/);
  }
});

test("quiet hides an ask and an allow", async () => {
  const host = await startExtension({ settings: askAboutPeek("quiet"), hasUI: true, answer: true });

  await host.call("peek", { path: "/a.ts" });
  await host.call("bash", { command: "ls" });

  assert.deepEqual(host.transcript(), []);
});

test("quiet prints a deny", async () => {
  const host = await startExtension({
    settings: `{
      "verbosity": "quiet",
      "rules": { "deny": [{ "tool": "bash", "pattern": "rm *", "message": "no removal" }] }
    }`,
  });

  await host.call("bash", { command: "rm -rf build" });

  assert.deepEqual(host.transcript(), ["pi-permissions deny bash: no removal"]);
});

test("normal prints an ask and hides an allow", async () => {
  const host = await startExtension({
    settings: `{
      "tools": { "peek": { "arg": "path", "operator": "glob" } },
      "rules": {
        "ask": [{ "tool": "peek", "pattern": "**" }],
        "allow": [{ "tool": "bash", "pattern": "**" }]
      }
    }`,
    hasUI: true,
    answer: true,
  });

  await host.call("peek", { path: "/a.ts" });
  await host.call("bash", { command: "ls" });

  // No verbosity key sits in the file, so the shipped default decides.
  assert.deepEqual(host.transcript(), ["pi-permissions allow peek"]);
});

test("normal prints an ask the default decision opened", async () => {
  const host = await startExtension({
    settings: `{ "tools": { "peek": { "arg": "path", "operator": "glob" } } }`,
    hasUI: true,
    answer: true,
  });

  await host.call("peek", { path: "/a.ts" });

  // The dialog cost the human an answer, so the line prints at normal.
  assert.deepEqual(host.transcript(), ["pi-permissions allow peek"]);
});

test("normal prints an ask that reached no dialog", async () => {
  const host = await startExtension({
    settings: `{
      "tools": { "peek": { "arg": "path", "operator": "glob" } },
      "defaultDecision": "allow",
      "rules": { "ask": [{ "tool": "peek", "pattern": "**" }] }
    }`,
    hasUI: false,
  });

  await host.call("peek", { path: "/a.ts" });

  // The ask rule failed for want of a dialog, so the human reads the line.
  assert.deepEqual(host.transcript(), ["pi-permissions allow peek"]);
});

test("verbose prints an allow", async () => {
  const host = await startExtension({
    settings: `{
      "verbosity": "verbose",
      "rules": { "allow": [{ "tool": "bash", "pattern": "**" }] }
    }`,
  });

  await host.call("bash", { command: "ls" });

  assert.deepEqual(host.transcript(), ["pi-permissions allow bash"]);
});

test("an error prints at the quietest level", async () => {
  // A hidden error would hide a blocked call, so quiet prints this line too.
  const host = await startExtension({
    settings: askAboutPeek("quiet"),
    hasUI: true,
    confirmError: "the dialog is gone",
  });

  await host.call("peek", { path: "/a.ts" });

  assert.deepEqual(host.transcript(), ["pi-permissions error: the dialog is gone"]);
});

test("a hidden line renders nothing, and the record still holds the decision", async () => {
  const host = await startExtension({
    settings: `{
      "verbosity": "quiet",
      "rules": { "allow": [{ "tool": "bash", "pattern": "**" }] }
    }`,
  });

  assert.equal(await host.call("bash", { command: "ls" }), undefined);

  assert.deepEqual(host.transcript(), []);
  // The level filters the display only, so every decision stays recorded.
  assert.equal(host.entries.length, 1);
});

test("a resumed session replays every stored decision at the level then in force", async () => {
  const first = await startExtension({
    settings: `{
      "verbosity": "quiet",
      "rules": {
        "deny": [{ "tool": "bash", "pattern": "rm *", "message": "no removal" }],
        "allow": [{ "tool": "bash", "pattern": "**" }]
      }
    }`,
  });
  await first.call("bash", { command: "rm -rf build" });
  await first.call("bash", { command: "ls" });
  assert.equal(first.entries.length, 2);
  assert.deepEqual(first.transcript(), ["pi-permissions deny bash: no removal"]);

  // The human raised the level, then resumed the session. The audit of the
  // stored decisions runs at the new level.
  const resumed = await startExtension({
    settings: `{
      "verbosity": "verbose",
      "rules": {
        "deny": [{ "tool": "bash", "pattern": "rm *", "message": "no removal" }],
        "allow": [{ "tool": "bash", "pattern": "**" }]
      }
    }`,
    storedEntries: first.entries,
  });
  await resumed.sessionStart("resume");

  assert.deepEqual(resumed.transcript(), [
    "pi-permissions deny bash: no removal",
    "pi-permissions allow bash",
  ]);
});
