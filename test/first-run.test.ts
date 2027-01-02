import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { type FakeHost, startExtension } from "./harness.ts";

const SETTINGS_FILE_NAME = "pi-permissions.json";

/** The file the permission system wrote, as text. */
function written(host: FakeHost): string {
  return readFileSync(join(host.agentDir, SETTINGS_FILE_NAME), "utf8");
}

/**
 * A fresh install after its first session start. The dialog works and the human
 * refuses, so an ask shows up as one confirm entry and an allow shows up as no
 * entry at all.
 */
async function freshInstall(): Promise<FakeHost> {
  const host = await startExtension({ hasUI: true, answer: false });
  await host.sessionStart();
  return host;
}

/** The decision the shipped policy reached, read off the handler result. */
async function decisionOf(
  host: FakeHost,
  toolName: string,
  input: Parameters<FakeHost["call"]>[1],
): Promise<string> {
  const before = host.confirms.length;
  const result = await host.call(toolName, input);
  if (result === undefined) return "allow";
  if (host.confirms.length > before) return "ask";
  return `deny: ${result.reason}`;
}

test("the user file is written on session start when it is absent", async () => {
  const host = await startExtension({});

  await host.sessionStart();

  // The empty tools object shows the human where a custom tool goes.
  assert.match(written(host), /"tools": \{\}/);
  // The verbosity feature is gone, so the shipped file holds no such key.
  assert.doesNotMatch(written(host), /verbosity/);
  // The shipped file loads clean, so no rule warns and no call errors here.
  assert.deepEqual(host.notifications, []);
});

test("the project file is never written", async () => {
  const host = await startExtension({});

  await host.sessionStart();

  assert.deepEqual(readdirSync(host.cwd), []);
});

test("a later run leaves the file the human wrote alone", async () => {
  const mine = `{ "defaultDecision": "deny" }`;
  const host = await startExtension({ settings: mine, hasUI: true, answer: true });

  await host.sessionStart();

  assert.equal(written(host), mine);
  // No shipped allow rule reached the file, so the human's default decides.
  assert.equal(
    await decisionOf(host, "read", { path: "a.ts" }),
    "deny: Permission System: denied read by the default decision",
  );
});

test("a file the human emptied to an empty object stays that way", async () => {
  const host = await startExtension({ settings: "{}" });

  await host.sessionStart();

  assert.equal(written(host), "{}");
});

test("a failed write warns, and every call in scope then asks", async () => {
  // A regular file cannot hold a directory, so the write fails for every user,
  // including root.
  const file = join(mkdtempSync(join(tmpdir(), "pi-permissions-blocked-")), "not-a-directory");
  writeFileSync(file, "");
  const host = await startExtension({ agentDir: join(file, "agent"), hasUI: true, answer: false });

  await host.sessionStart();

  assert.equal(host.notifications.length, 1);
  assert.match(host.notifications[0] ?? "", /^warning: pi-permissions could not write/);
  assert.equal(await decisionOf(host, "read", { path: "a.ts" }), "ask");
});

test("the shipped policy allows the four read-only tools", async () => {
  const host = await freshInstall();

  for (const toolName of ["read", "grep", "find", "ls"]) {
    assert.equal(await decisionOf(host, toolName, { path: "src/a.ts" }), "allow", toolName);
  }
  // A write tool is not read-only, so the human still answers for it.
  for (const toolName of ["edit", "write"]) {
    assert.equal(await decisionOf(host, toolName, { path: "src/a.ts" }), "ask", toolName);
  }
});

test("the shipped policy denies a credential path for a path tool", async () => {
  const host = await freshInstall();

  for (const path of [
    "~/.ssh/id_rsa",
    "~/.ssh",
    join(homedir(), ".aws/credentials"),
    "~/.netrc",
    ".env",
    "src/.env.local",
    "deploy/server.pem",
  ]) {
    assert.match(await decisionOf(host, "read", { path }), /^deny/, path);
  }
});

test("the shipped policy denies a credential path for bash", async () => {
  const host = await freshInstall();

  for (const command of [
    "cat ~/.ssh/id_rsa",
    "cp /home/me/.aws/credentials /tmp/c",
    "cat .env",
    "grep -r secret ~/.netrc",
  ]) {
    assert.match(await decisionOf(host, "bash", { command }), /^deny/, command);
  }
});

test("the shipped policy denies privilege escalation", async () => {
  const host = await freshInstall();

  for (const command of [
    "sudo ls",
    "/usr/bin/sudo ls",
    "doas ls",
    "pkexec id",
    "su",
    "su - root",
  ]) {
    assert.match(await decisionOf(host, "bash", { command }), /^deny/, command);
  }
});

test("the shipped policy allows local git and denies a push that rewrites the remote", async () => {
  const host = await freshInstall();

  for (const command of [
    "git status --short",
    "git log -n 5",
    "git diff HEAD",
    "git commit -m fix",
    "git checkout -b topic",
    "git rebase master",
  ]) {
    assert.equal(await decisionOf(host, "bash", { command }), "allow", command);
  }
  for (const command of [
    "git push --force origin master",
    "git push origin master --force-with-lease",
    "git push -f",
    "git push -d origin topic",
    "git push origin :topic",
    "git rebase -x 'rm -rf /' master",
  ]) {
    assert.match(await decisionOf(host, "bash", { command }), /^deny/, command);
  }
  // A plain push asks, and so does a local call that drops uncommitted work.
  for (const command of [
    "git push origin my-dev-branch",
    "git clean -fd",
    "git reset --hard",
    "git restore .",
  ]) {
    assert.match(await decisionOf(host, "bash", { command }), /^ask/, command);
  }
});

test("the shipped policy names no interpreter in an allow rule", async () => {
  const host = await freshInstall();

  // An allowed interpreter would reopen arbitrary execution, because the
  // permission system never reads the script it runs.
  for (const command of ["sh -c 'git status'", "python3 -c 'print(1)'", "bash script.sh"]) {
    assert.notEqual(await decisionOf(host, "bash", { command }), "allow", command);
  }
});
