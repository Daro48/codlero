import assert from "node:assert/strict";
import { test } from "node:test";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { EventEmitter, once } from "node:events";
import { PassThrough } from "node:stream";
import { createHost } from "./host.mjs";

test("Codex und Cursor teilen das Teamboard", async t => {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(),
  });
  const mock = t.mock.method(childProcess, "spawn", () => child);
  syncBuiltinESMExports();
  t.after(() => { mock.mock.restore(); syncBuiltinESMExports(); });
  const sdk = { Agent: { create: async options => ({
    agentId: "cursor",
    async send() {
      const tools = options.local.customTools;
      child.emit("ready", tools);
      return { async *stream() { await once(child, "stop"); }, wait: async () => ({ status: "finished" }) };
    },
  }) } };
  const host = createHost({ sdk, emit() {} });
  const start = (agent, id, readOnly = false) => host.handle({
    type: "send", agent, title: agent, cwd: process.cwd(), model: { id }, text: "Los", apiKey: "k", readOnly,
  });
  const ready = once(child, "ready");
  const cursor = start("Cursor", "m");
  const [tools] = await ready;
  await tools.share_plan.execute({ summary: "Suche", files: ["liste.ts"] });
  const send = msg => child.stdout.write(JSON.stringify(msg) + "\n");
  const read = async () => JSON.parse((await once(child.stdin, "data"))[0]);
  for (const planning of [false, true]) {
    const init = read();
    const run = start("Codex", "openai:codex", planning);
    assert.ok((await init).params.capabilities.experimentalApi);
    const exchange = async msg => {
      const response = read();
      send(msg);
      return response;
    };
    const account = new Promise(resolve => child.stdin.once("data", () => resolve(read())));
    send({ id: 1, result: {} });
    assert.equal((await account).method, "account/read");
    const thread = await exchange({ id: 2, result: { account: { type: "chatgpt" } } });
    assert.deepEqual(thread.params.dynamicTools.map(x => x.name),
      planning ? ["check_team", "send_message"] : ["check_team", "send_message", "share_plan"]);
    await exchange({ id: 3, result: { thread: { id: "x" } } });
    const call = async (tool, args = {}) => (await exchange({
      id: 7, method: "item/tool/call", params: { tool, arguments: args, callId: "a" },
    })).result;
    assert.match((await call("check_team")).contentItems[0].text, /liste.ts/);
    assert.ok((await call("send_message", { text: "Hallo" })).success);
    assert.equal((await call("share_plan", { summary: "Test", files: ["test.ts"] })).success, !planning);
    assert.match(await tools.check_team.execute({}), /Hallo/);
    send({ method: "turn/completed", params: { turn: { status: "completed" } } });
    await run;
    child.emit("close");
    if (!planning) {
      child.stdin = new PassThrough();
      child.stdout = new PassThrough();
    }
  }
  child.emit("stop");
  await cursor;
});
