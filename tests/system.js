import test from "node:test";
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { schema } from "../src/queue.js";
test("reject unsafe job settings", () => {
  for (const patch of [
    { priority: 0 },
    { attempts: 11 },
    { input: "-1" },
    { runAt: "today" },
    { type: "unknown" },
  ])
    assert(!schema.safeParse({ type: "sleep", input: "0", ...patch }).success);
});
async function fixture(t) {
  const env = {
    ...process.env,
    QUEUE_NAME: randomUUID(),
    PORT: "0",
    CONCURRENCY: "1",
    LEASE_MS: "600",
  };
  function launch(file) {
    const child = fork("src/" + file + ".js", { env });
    t.after(() => {
      if (child.exitCode === null && !child.signalCode) child.kill("SIGKILL");
    });
    return child;
  }
  const api = launch("api");
  const [port] = await once(api, "message", {
    signal: AbortSignal.timeout(5000),
  });
  const url = "http://127.0.0.1:" + port + "/jobs";
  const post = (path, body) =>
    fetch(url + path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  async function add(opts) {
    const r = await post("", { type: "sleep", input: "20", ...opts });
    assert.equal(r.status, 201);
    return (await r.json()).id;
  }
  async function get(path) {
    return (await fetch(url + path)).json();
  }
  async function until(id, state) {
    for (let i = 0; i < 200; i++) {
      const job = await get("/" + id);
      if (job.state === state) return job;
      await sleep(40);
    }
    assert.fail("Timed out waiting for " + state);
  }
  return { add, get, post, until, start: () => launch("worker") };
}
test("priority, scheduling and results", async (t) => {
  const { add, start, get, until, post } = await fixture(t);
  const low = await add({ priority: 90 });
  const high = await add({ priority: 1, type: "parse-json", input: "[42]" });
  const due = Date.now() + 800;
  const later = await add({ runAt: new Date(due).toISOString() });
  assert.equal((await get("")).totals.queued, 2);
  assert.equal((await post("/" + low + "/retry")).status, 409);
  start();
  const a = await until(high, "completed");
  assert.deepEqual(a.result, [42]);
  assert(a.finished <= (await until(low, "completed")).started);
  assert((await until(later, "completed")).started >= due - 5);
});
test("exponential retries, dead letters and concurrent replay", async (t) => {
  const { add, start, get, until, post } = await fixture(t);
  const id = await add({
    type: "parse-json",
    input: "{",
    attempts: 3,
    backoffMs: 200,
  });
  start();
  const failed = await until(id, "failed");
  assert.equal(failed.attemptsMade, 3);
  assert(failed.finished - failed.created >= 600);
  assert.equal((await get("?state=failed")).jobs[0].id, id);
  const replay = () => post("/" + id + "/retry").then((r) => r.status);
  assert.deepEqual(
    (await Promise.all([replay(), replay()])).sort(),
    [202, 409],
  );
  const again = await until(id, "failed");
  assert.equal(again.attemptsMade, 3);
  assert(again.finished - failed.finished >= 590);
});
test("SIGKILL before acknowledgment delivers again", async (t) => {
  const { add, start, until } = await fixture(t);
  const id = await add({ input: "1100" });
  const first = start();
  await until(id, "active");
  first.kill("SIGKILL");
  await once(first, "exit");
  start();
  assert.equal((await until(id, "completed")).starts, 2);
});
