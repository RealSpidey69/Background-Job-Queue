import { Queue } from "bullmq";
import { z } from "zod";
export const name = process.env.QUEUE_NAME || "relay";
export const connection = {
  url: process.env.REDIS_URL || "redis://127.0.0.1:6379",
};
export function producer() {
  const queue = new Queue(name, {
    connection: {
      ...connection,
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
    },
  });
  queue.on("error", (e) => console.error(e.message));
  return queue;
}
export const schema = z
  .strictObject({
    type: z.enum(["sha256", "parse-json", "sleep"]),
    input: z.string().max(32000),
    priority: z.int().min(1).max(100).default(50),
    attempts: z.int().min(1).max(10).default(4),
    backoffMs: z.int().min(100).max(60000).default(1000),
    runAt: z.iso.datetime({ offset: true }).optional(),
  })
  .refine(
    (j) =>
      j.type !== "sleep" || (/^\d+$/.test(j.input) && Number(j.input) <= 60000),
    "Sleep requires 0–60000 milliseconds",
  );
export const groups = {
  queued: ["prioritized", "wait"],
  running: ["active"],
  scheduled: ["delayed"],
  failed: ["failed"],
  completed: ["completed"],
};
export function describe(job) {
  return {
    id: job.id,
    type: job.name,
    input: job.data.input,
    priority: job.opts.priority,
    attempts: job.opts.attempts,
    attemptsMade: job.attemptsMade,
    starts: job.attemptsStarted,
    created: job.timestamp,
    started: job.processedOn,
    finished: job.finishedOn,
    error: job.failedReason,
    result: job.returnvalue,
  };
}
