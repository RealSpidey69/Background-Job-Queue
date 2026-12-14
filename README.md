# Relay · Background job queue

An Express producer, independent Node.js workers and a browser console share one BullMQ queue in Redis. Workers can start and stop independently of the API.

```mermaid
flowchart LR
  Client --> API
  Console --> API
  API --> Redis[(Redis AOF)]
  Redis -->|Priority and due time| Workers
  Workers -->|Result or delayed retry| Redis
  Workers -->|Exhausted| DLQ[Redis failed set]
  DLQ -->|Manual retry via API| Redis
```

## Run locally

With Docker Compose v2, run from the repository root.

```sh
docker compose up -d --build --scale worker=2
docker compose logs -f worker
```

Open [the console](http://127.0.0.1:3100). Choose **New job**, select **sleep**, and enter **10000** to watch a ten-second task in Running. For a dead letter, submit **parse-json** with input `{` and one attempt. Under **Failed · DLQ**, inspect its error and click **Retry**. This replays the same input, so malformed JSON fails again. Submit a new job to correct the input.

The console refreshes every 2.5 seconds. Short jobs may go directly to Completed between refreshes. Stop with `docker compose down`. The named data volume survives shutdown.

**Local trust boundary.** The console and API expose job inputs, results and replay without authentication. Compose binds port 3100 to loopback. Use an authenticated reverse proxy, TLS and network restrictions before sharing access. Keep credentials out of job payloads.

## Producer API

```sh
curl -i http://127.0.0.1:3100/jobs -H 'Content-Type: application/json' \
  -d '{"type":"sha256","input":"hello","priority":2,"attempts":4,"backoffMs":1000}'
curl 'http://127.0.0.1:3100/jobs?state=completed&offset=0'
curl http://127.0.0.1:3100/jobs/1
curl -X POST http://127.0.0.1:3100/jobs/1/retry
```

- POST /jobs returns 201 with the assigned ID after Redis accepts the job. Invalid input returns 400. Use a string input up to 32,000 characters for sha256 (UTF-8 digest), parse-json (parsed value), or sleep (0–60000 milliseconds).
- Set optional `runAt` to an ISO timestamp with zone, e.g. `2030-01-01T12:00:00Z`. Past times run immediately. Capacity and clock synchronization affect actual start time. Scheduling is one-shot.
- Priority ranges from 1 (highest) to 100, default 50. Equal priorities use FIFO. Running jobs are never preempted. Sustained high-priority traffic can starve other work.
- GET /jobs accepts queued, running, scheduled, failed or completed as state. Results include totals and up to 25 rows per page. Scheduled includes delayed retries. GET /jobs/:id returns BullMQ's native state and details. Timestamps are Unix milliseconds.
- POST /jobs/:id/retry accepts only failed jobs (202), rejects other states (409) and returns 404 for unknown IDs. Replays use the same ID with fresh attempt counters.
- Attempts include the first execution (1–10, default 4). After failure number n the delay is `backoffMs × 2^(n-1)` with a base of 100–60000 ms. Defaults give 1, 2 and 4 second delays. Exhausted jobs stay in Redis's failed set, the dead-letter queue. This avoids a second write that could lose a failed job. Completed history retains the latest 1,000. Monitor disk and memory as dead letters accumulate.

## At-least-once delivery and worker crashes

A worker atomically claims a job with a renewable 30-second lock. Successful handler return lets BullMQ record completion. SIGTERM stops new claims and waits for active work. After SIGKILL or a lost connection, the lease expires. A live worker periodically checks stalled jobs and requeues abandoned work. Recovery can take multiple check intervals and requires a running worker. Two stall recoveries are permitted before the next stall routes the job to the failed set. This limit is independent of ordinary exception retries.

A worker can finish a side effect and die before recording success. Another worker may execute the same job again. The included handlers are safe to repeat. For new handlers, use a stable business operation ID and a unique constraint in the same transaction as the effect, or pass that ID to an idempotent downstream API. A producer retry after an ambiguous network timeout can create a second job ID. Isolate CPU-heavy handlers so they cannot block lock renewal.

Delivery assumes Redis keeps acknowledged writes and workers eventually run. Compose uses append-only persistence, fsync on every write and no eviction, trading throughput for durability. One Redis instance cannot survive permanent volume loss. Back up data and plan failover before production use.

## Development and verification

Use Node 24 with a dedicated Redis 7 instance. Run the API and worker commands in separate terminals with the same Redis settings.

```sh
npm ci
export REDIS_URL=redis://127.0.0.1:6379
npm test
npm start
# In another terminal
npm run worker
```

Native defaults are 127.0.0.1:3000, queue relay and four concurrent jobs per worker. Configure HOST, PORT, REDIS_URL, QUEUE_NAME and CONCURRENCY through the environment. LEASE_MS shortens the lease and scan interval for tests.

- src/api.js serves the REST API and static UI in public/.
- src/queue.js defines validation, queue connections and state mappings.
- src/worker.js dispatches tasks. Extend the schema and worker together and deploy compatible workers before accepting a new task type.
- tests/system.js launches real processes with unique queue names. It checks validation, priority, scheduling, results, backoff, dead letters, racing retries and recovery after killing a worker mid-job. Tests leave isolated job records in the test database.
