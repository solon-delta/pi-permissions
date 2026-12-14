import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { startExtension } from "./harness.ts";

/** A file that hides every allow, so a level change is visible in the screen. */
const QUIET_ALLOW_BASH = `{
  "verbosity": "quiet",
  "rules": { "allow": [{ "tool": "bash", "pattern": "**" }] }
}`;

const SETTINGS_FILE_NAME = "pi-permissions.json";

test("the command takes one word, which is quiet, normal, or verbose", async () => {
  for (const word of ["quiet", "normal", "verbose"]) {
    const host = await startExtension({ settings: QUIET_ALLOW_BASH });
    await host.sessionStart();

    await host.command(word);
    await host.command("");

    assert.deepEqual(host.notifications, [
      `info: pi-permissions verbosity is now ${word}`,
      `info: pi-permissions verbosity is ${word}`,
    ]);
  }
});

test("the command with no argument notifies the current level", async () => {
  const host = await startExtension({ settings: QUIET_ALLOW_BASH });
  await host.sessionStart();

  await host.command("  ");

  // The file holds the level, so the command reports what the file set.
  assert.deepEqual(host.notifications, ["info: pi-permissions verbosity is quiet"]);
});

test("a bad argument notifies the three valid words", async () => {
  const host = await startExtension({ settings: QUIET_ALLOW_BASH });
  await host.sessionStart();

  await host.command("loud");

  assert.deepEqual(host.notifications, [
    "error: pi-permissions verbosity takes quiet, normal, or verbose",
  ]);
  // A bad word changes nothing, so the level the file set still holds.
  await host.call("bash", { command: "ls" });
  assert.deepEqual(host.screen, []);
});

test("a new level reaches later lines only", async () => {
  const host = await startExtension({ settings: QUIET_ALLOW_BASH });
  await host.sessionStart();
  await host.call("bash", { command: "ls" });
  // The quiet level hid this line, and the host exposes no call that redraws
  // the transcript. So the line stays hidden on the screen.
  assert.deepEqual(host.screen, []);

  await host.command("verbose");
  await host.call("bash", { command: "ls -a" });

  // The second call is the only line the human reads at the new level.
  assert.deepEqual(host.screen, ["pi-permissions allow bash"]);
});

test("the command writes no file", async () => {
  const host = await startExtension({ settings: QUIET_ALLOW_BASH });
  await host.sessionStart();
  const path = join(host.agentDir, SETTINGS_FILE_NAME);
  const before = readFileSync(path, "utf8");
  const stamp = statSync(path).mtimeMs;

  await host.command("verbose");

  assert.equal(readFileSync(path, "utf8"), before);
  assert.equal(statSync(path).mtimeMs, stamp);
});

test("a restart reads the level from the settings file again", async () => {
  const first = await startExtension({ settings: QUIET_ALLOW_BASH });
  await first.sessionStart();
  await first.command("verbose");

  // The same agent directory holds the untouched file, so this is the restart.
  const second = await startExtension({ agentDir: first.agentDir });
  await second.sessionStart();
  await second.call("bash", { command: "ls" });

  assert.deepEqual(second.screen, []);
});
