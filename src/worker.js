import { Worker } from "bullmq";
import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { name, connection } from "./queue.js";
async function execute({ name, data: { input } }) {
  switch (name) {
    case "sha256":
      return createHash("sha256").update(input).digest("hex");
    case "parse-json":
      return JSON.parse(input);
    case "sleep":
      await sleep(Number(input));
      return { elapsedTargetMs: Number(input) };
    default:
      throw Error("Unsupported job type");
  }
}
// A short lease is useful in crash tests. Production uses 30s with automatic renewal.
const lease = Number(process.env.LEASE_MS || 30000);
const worker = new Worker(name, execute, {
  connection,
  concurrency: Number(process.env.CONCURRENCY || 4),
  lockDuration: lease,
  stalledInterval: lease,
  maxStalledCount: 2,
});
worker.on("error", (e) => console.error(e.message));
worker.on("failed", (job, e) => console.error("failed", job?.id, e.message));
worker.on("stalled", (id) => console.warn("recovered", id));
for (const sig of ["SIGINT", "SIGTERM"])
  process.once(sig, () => worker.close());
