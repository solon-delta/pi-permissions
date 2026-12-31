import assert from "node:assert/strict";
import { test } from "node:test";
import { type RpcAgent, startRpcAgent, type ToolCallOutcome } from "./rpc-host.ts";

/** A file that sends every `read` call to the ask dialog. */
const ASKS_EVERY_READ = `{
  "rules": { "ask": [{ "tool": "read", "pattern": "**" }] }
}`;

/** The text one ended tool call carries, which is its output or its reason. */
function textOf(outcome: ToolCallOutcome): string {
  return outcome.result.content.map((block) => block.text ?? "").join("\n");
}

test("the ask reaches the client as a confirm request naming the tool and the value", async (t) => {
  const agent: RpcAgent = startRpcAgent(ASKS_EVERY_READ);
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
  const outcome = await agent.nextOutcome();

  assert.equal(outcome.toolName, "read");
  assert.equal(outcome.isError, false);
  assert.match(textOf(outcome), new RegExp(agent.readText));
});

test("a refused answer blocks the tool call", async (t) => {
  const agent = startRpcAgent(ASKS_EVERY_READ);
  t.after(() => agent.stop());

  agent.prompt("read the file");
  const request = await agent.nextConfirm();
  agent.answer(request.id, { confirmed: false });
  const outcome = await agent.nextOutcome();

  assert.equal(outcome.toolName, "read");
  assert.equal(outcome.isError, true);
  assert.match(textOf(outcome), /pi-permissions denied read/);
});

test("a cancelled answer blocks the tool call", async (t) => {
  const agent = startRpcAgent(ASKS_EVERY_READ);
  t.after(() => agent.stop());

  agent.prompt("read the file");
  const request = await agent.nextConfirm();
  agent.answer(request.id, { cancelled: true });
  const outcome = await agent.nextOutcome();

  assert.equal(outcome.toolName, "read");
  assert.equal(outcome.isError, true);
  assert.match(textOf(outcome), /pi-permissions denied read/);
});
