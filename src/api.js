import express from "express";
import { producer, schema, groups, describe } from "./queue.js";
const queue = producer();
const app = express();
app.use(express.json({ limit: "160kb" }));
app.use(express.static("public"));
app.post("/jobs", async (req, res) => {
  const parsed = schema.safeParse(req.body);
  if (!parsed.success)
    return res
      .status(400)
      .json({ error: parsed.error.issues.map((i) => i.message).join(", ") });
  const { type, input, priority, attempts, backoffMs, runAt } = parsed.data;
  const job = await queue.add(
    type,
    { input },
    {
      priority,
      attempts,
      backoff: { type: "exponential", delay: backoffMs },
      delay: runAt ? Math.max(0, Date.parse(runAt) - Date.now()) : 0,
      removeOnComplete: 1000,
    },
  );
  res.status(201).json(describe(job));
});
app.get("/jobs", async (req, res) => {
  const { state = "queued", offset = "0" } = req.query;
  if (
    typeof state !== "string" ||
    !Object.hasOwn(groups, state) ||
    typeof offset !== "string" ||
    !/^\d{1,8}$/.test(offset)
  )
    return res.sendStatus(400);
  const counts = await queue.getJobCounts(...Object.values(groups).flat());
  const totals = Object.fromEntries(
    Object.entries(groups).map(([k, v]) => [
      k,
      v.reduce((n, s) => n + counts[s], 0),
    ]),
  );
  const jobs = await queue.getJobs(
    groups[state],
    Number(offset),
    Number(offset) + 24,
    ["queued", "scheduled"].includes(state),
  );
  res.json({ totals, jobs: jobs.filter(Boolean).map(describe) });
});
app.param("id", (req, res, next, id) => {
  // Only automatic numeric IDs are valid here. Redis also stores queue metadata under this prefix.
  if (!/^[1-9][0-9]{0,19}$/.test(id)) return res.sendStatus(404);
  next();
});
app.get("/jobs/:id", async (req, res) => {
  const job = await queue.getJob(req.params.id);
  if (!job) return res.sendStatus(404);
  res.json({ ...describe(job), state: await job.getState() });
});
app.post("/jobs/:id/retry", async (req, res) => {
  const job = await queue.getJob(req.params.id);
  if (!job) return res.sendStatus(404);
  // Redis checks membership atomically, so concurrent operators cannot replay twice.
  try {
    await job.retry("failed", {
      resetAttemptsMade: true,
      resetAttemptsStarted: true,
    });
  } catch (e) {
    if ((await job.getState()) !== "failed")
      return res
        .status(409)
        .json({ error: "Only dead letters can be retried" });
    throw e;
  }
  res.status(202).json({ id: job.id });
});
app.use((e, req, res, next) => {
  if (e.status === 400 || e.status === 413) return res.sendStatus(e.status);
  console.error(e.message);
  res.status(503).json({ error: "Queue unavailable" });
});
await queue.waitUntilReady();
const server = app.listen(
  Number(process.env.PORT ?? 3000),
  process.env.HOST || "127.0.0.1",
  () => process.send?.(server.address().port),
);
for (const sig of ["SIGINT", "SIGTERM"])
  process.once(sig, () => server.close(() => queue.close()));
