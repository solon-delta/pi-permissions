import assert from "node:assert/strict";
import { test } from "node:test";
import { startRpcAgent, type ToolCallEnd } from "./rpc-host.ts";

/** A file that sends every `read` call to the ask dialog. */
const ASKS_EVERY_READ = `{
  "rules": { "ask": [{ "tool": "read", "pattern": "**" }] }
}`;

/** The text one ended tool call carries, which is its output or its reason. */
function textOf(end: ToolCallEnd): string {
  return end.result.content.map((block) => block.text ?? "").join("\n");
}

test("the ask reaches the client as a confirm request naming the tool and the value", async (t) => {
  const agent = startRpcAgent(ASKS_EVERY_READ);
  t.after(() => agent.stop());

  agent.prompt("read the file");
  const request = await agent.nextConfirm();

  assert.equal(request.title, "Permission");
  assert.equal(request.message, `Allow the read call on ${agent.readPath}?`);
});

test("a confirmed answer runs the tool call", async (t) => {
  const agent = startRpcAgent(ASKS_EVERY_READ);
  t.after(() => agent.stop());

  agent.prompt("read the file");
  const request = await agent.nextConfirm();
  agent.answer(request.id, { confirmed: true });
  const end = await agent.nextToolCallEnd();

  assert.equal(end.toolName, "read");
  assert.equal(end.isError, false);
  assert.match(textOf(end), new RegExp(agent.readText));
});

test("a refused answer blocks the tool call", async (t) => {
  const agent = startRpcAgent(ASKS_EVERY_READ);
  t.after(() => agent.stop());

  agent.prompt("read the file");
  const request = await agent.nextConfirm();
  agent.answer(request.id, { confirmed: false });
  const end = await agent.nextToolCallEnd();

  assert.equal(end.toolName, "read");
  assert.equal(end.isError, true);
  assert.match(textOf(end), /Permission System: the human denied this call in the dialog/);
});

test("a cancelled answer blocks the tool call", async (t) => {
  const agent = startRpcAgent(ASKS_EVERY_READ);
  t.after(() => agent.stop());

  agent.prompt("read the file");
  const request = await agent.nextConfirm();
  agent.answer(request.id, { cancelled: true });
  const end = await agent.nextToolCallEnd();

  assert.equal(end.toolName, "read");
  assert.equal(end.isError, true);
  assert.match(textOf(end), /Permission System: the human denied this call in the dialog/);
});
