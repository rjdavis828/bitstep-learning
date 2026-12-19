---
id: p4-de-cdc
title: Advanced streaming: change data feed, stream joins, sessions and operating streams
week: 11
minutes: 180
type: lesson
track: de
workspace: Jobs & Pipelines=/jobs; Catalog=/explore/data
---
Phase 2 covered the core: Auto Loader, checkpoints, watermarks, `foreachBatch` + MERGE, and AUTO CDC into SCD1/SCD2. This track lesson covers what streaming-heavy teams expect next:
- propagating changes **out** of Delta tables
- message-bus sources
- stream-stream joins and sessionization
- how to **operate** streams in production

## 1. Change data feed (CDF): CDC out of a Delta table

When an upstream Delta table gets **updates and deletes**, downstream jobs shouldn't re-read the whole table. **CDF** lets them read just the changed rows. Demo on a plain Delta table you control. Pipeline-managed tables expose their own change feed differently, so a hand-made table keeps the demo clear:

```sql
CREATE SCHEMA IF NOT EXISTS workspace.de_track;

DROP TABLE IF EXISTS workspace.de_track.accounts;   -- CREATE OR REPLACE keeps history, which would shift the version numbers below on a re-run
CREATE TABLE workspace.de_track.accounts (id INT, plan STRING, mrr DECIMAL(10,2))
TBLPROPERTIES (delta.enableChangeDataFeed = true);

INSERT INTO workspace.de_track.accounts VALUES (1, 'free', 0), (2, 'pro', 49), (3, 'pro', 49);  -- version 1
UPDATE workspace.de_track.accounts SET plan = 'team', mrr = 199 WHERE id = 2;                  -- version 2
DELETE FROM workspace.de_track.accounts WHERE id = 3;                                          -- version 3

SELECT id, plan, mrr, _change_type, _commit_version
FROM table_changes('workspace.de_track.accounts', 1)
ORDER BY _commit_version, id, _change_type;
```

| `_change_type` | Row content |
|---|---|
| `insert` | The new row |
| `update_preimage` | The row **before** the update |
| `update_postimage` | The row **after** the update |
| `delete` | The deleted row's last values |

Typical consumer: incrementally maintain an aggregate (MRR by plan) by applying deltas instead of recomputing. Pre-images subtract, post-images and inserts add, and deletes subtract:

```sql
SELECT plan,
       SUM(CASE WHEN _change_type IN ('insert', 'update_postimage') THEN mrr
                WHEN _change_type IN ('delete', 'update_preimage')  THEN -mrr END) AS mrr_delta
FROM table_changes('workspace.de_track.accounts', 2)       -- only changes after the initial load
GROUP BY plan;
```

In streaming: `spark.readStream.option("readChangeFeed", "true").option("startingVersion", 2).table("workspace.de_track.accounts")`, typically written with `foreachBatch` + MERGE.

## 2. Message-bus sources: Kafka, Kinesis, Event Hubs

Many companies stream events through **Apache Kafka** (or AWS Kinesis, Azure Event Hubs, Google Pub/Sub). Free Edition can't reach a private Kafka cluster, but you should recognise and be able to write this code:

```python
raw = (spark.readStream.format("kafka")
       .option("kafka.bootstrap.servers", "broker1:9092,broker2:9092")
       .option("subscribe", "orders")
       .option("startingOffsets", "earliest")            # only used the very first time; then the checkpoint rules
       .option("kafka.security.protocol", "SASL_SSL")      # credentials come from a secret scope, never literals
       .load())

orders = (raw.select(F.col("key").cast("string"), F.col("value").cast("string").alias("json"),
                     "topic", "partition", "offset", F.col("timestamp").alias("kafka_ts"))
          .withColumn("v", F.expr("parse_json(json)")))   # land as VARIANT in bronze
```

Key concepts:
- A **topic** is split into **partitions**, each an ordered log. **Offsets** identify a message's position in its partition. Ordering is guaranteed **only within a partition**, which is why CDC topics are keyed by entity ID.
- **Retention**: Kafka deletes old messages (e.g. after 7 days). If your stream is down longer than that, data is lost. Monitor lag.
- **Bronze should keep** `topic`, `partition`, `offset` and the raw value. They're your replay and dedupe keys.
- **Lakeflow Connect** provides managed connectors (SaaS apps, databases) that land data and CDC into Delta without you writing Kafka code.

## 3. Practising streams locally: the rate source

You can create a synthetic stream in any workspace. On serverless, run it with `availableNow`-style bounded reads, or generate files with your generator and stream those:

```python
events = (spark.readStream.format("rate-micro-batch")
          .option("rowsPerBatch", 1000)
          .option("startTimestamp", 1767225600000)             # epoch ms; without it, timestamps start in 1970
          .load()                                              # columns: timestamp, value
          .withColumn("user_id", (F.col("value") % 50).cast("int"))
          .withColumn("page", F.element_at(F.array(*[F.lit(p) for p in ["/", "/search", "/product", "/cart", "/checkout"]]),
                                           (F.col("value") % 5 + 1).cast("int"))))
```

> **Free Edition:** Serverless supports only `availableNow` / once-style triggers, and some sources, like an unbounded rate stream, need a continuously running trigger. If a source isn't supported, write files with a generator (like your orders generator) and read them with Auto Loader. The streaming logic is identical.

## 4. Stream-stream joins

Joining two streams (e.g. `ad_impressions` with `ad_clicks`) means Spark must **buffer** rows from both sides until a match can no longer arrive. Without limits, that buffer grows forever. You bound it with **watermarks on both sides** and a **time-range condition**:

```python
impressions = spark.readStream.table("workspace.de_track.impressions").withWatermark("imp_ts", "2 hours")
clicks      = spark.readStream.table("workspace.de_track.clicks").withWatermark("click_ts", "3 hours")

attributed = impressions.join(
    clicks,
    F.expr("""clicks.ad_id = impressions.ad_id AND
              click_ts BETWEEN imp_ts AND imp_ts + INTERVAL 1 HOUR"""),
    "leftOuter",     # outer joins need watermarks; unmatched impressions are emitted once the watermark passes
)
```

This is illustrative: the `impressions` and `clicks` tables don't exist in your workspace. (Alias the DataFrames with `.alias("impressions")` and `.alias("clicks")` for the expression to resolve.) The interview-level understanding: **state = rows that might still match**. The watermark + time range tell Spark when a row can be forgotten.

## 5. Sessionization

"Group a user's clicks into sessions separated by 30 minutes of inactivity" is a classic streaming and SQL interview problem.

**Streaming:** session windows.

```python
sessions = (events.withWatermark("timestamp", "1 hour")
            .groupBy("user_id", F.session_window("timestamp", "30 minutes"))
            .agg(F.count("*").alias("events"), F.collect_list("page").alias("path")))
```

**Batch SQL:** the same thing with window functions. Memorize this pattern. First make some click data:

```sql
CREATE OR REPLACE TABLE workspace.de_track.click_events AS
SELECT CAST(id % 20 AS INT) AS user_id,
       timestampadd(MINUTE, CAST(floor(rand(42) * 4320) AS INT), TIMESTAMP'2026-03-01 00:00:00') AS ts   -- spread over 3 days, so users have several sessions
FROM range(2000);
```

```sql
WITH e AS (
  SELECT user_id, ts,
         CASE WHEN ts - LAG(ts) OVER (PARTITION BY user_id ORDER BY ts) > INTERVAL 30 MINUTES
                   OR LAG(ts) OVER (PARTITION BY user_id ORDER BY ts) IS NULL
              THEN 1 ELSE 0 END AS new_session
  FROM workspace.de_track.click_events
)
SELECT user_id, ts,
       SUM(new_session) OVER (PARTITION BY user_id ORDER BY ts ROWS UNBOUNDED PRECEDING) AS session_no
FROM e;
```

## 6. Operating streams in production

| Concern | What to do |
|---|---|
| **Monitoring** | Read `query.lastProgress` / `recentProgress` (input rows/sec, processing rate, batch duration, state size), or the pipeline event log; alert when processing rate < input rate (lag growing) |
| **Schema changes** | Auto Loader evolution + job retries; for Kafka/VARIANT bronze, schema changes only affect silver |
| **Reprocessing** | New checkpoint + `CREATE OR REPLACE` target (or full refresh of a streaming table) to rebuild from the source; only possible while the source still has the data |
| **Changing query logic** | Some changes are incompatible with existing state (e.g. changing aggregation keys): you need a new checkpoint. Stateless changes (add a column) usually aren't |
| **Upstream updates/deletes** | `skipChangeCommits` or read CDF |
| **Small files** | Streaming writes many small files; rely on optimized writes/auto compaction and predictive optimization |
| **Exactly-once to external systems** | Delta sinks are idempotent; for external sinks in `foreachBatch`, use the `batch_id` to make writes idempotent |

```python
# Uses the stream_lab table from the Phase 2 streaming lesson. A fresh checkpoint each run means
# there is always data to process (re-using one prints None: nothing new to read).
import uuid
q = (spark.readStream.table("workspace.stream_lab.order_events")
     .writeStream.format("delta")
     .option("checkpointLocation", f"/Volumes/workspace/stream_lab/checkpoints/progress_demo_{uuid.uuid4().hex[:8]}")
     .trigger(availableNow=True).toTable("workspace.de_track.events_copy"))
q.awaitTermination()
import json
print(json.dumps(q.lastProgress, indent=2, default=str)[:3000])   # numInputRows, durationMs, sources, sink, stateOperators
```

> **On the job:** Streaming incidents are usually one of four things:
> - **lag** (input faster than processing)
> - **state blow-up** (missing watermark)
> - **source retention exceeded** (data gone from Kafka before you read it)
> - **a schema or logic change that's incompatible with the checkpoint**
>
> Knowing those four by name puts you ahead in streaming interviews.

```quiz
Q: An UPDATE changes one row in a CDF-enabled table. What appears in table_changes for that commit?
- [ ] One row with _change_type = 'update'
- [x] Two rows: update_preimage and update_postimage
- [ ] Nothing, CDF only tracks inserts
> CDF gives both images so consumers can compute deltas.

Q: Why do stream-stream joins need watermarks on both inputs?
- [x] To bound how long unmatched rows are kept in state
- [ ] Because Delta requires them
- [ ] To sort the output
> Without watermarks, every row ever seen must be kept in case a future match arrives.

Q: Your Kafka-backed stream was down for 10 days; the topic retention is 7 days. What happened?
- [ ] Nothing, the checkpoint stores the missing data
- [x] Messages older than 7 days were deleted from Kafka before you read them: data loss
- [ ] Spark automatically replays from bronze
> The checkpoint stores positions, not data. Monitor lag against retention.

Q: You change a streaming aggregation's grouping keys and restart with the same checkpoint. What's likely?
- [ ] It works and recomputes history
- [x] It fails or produces wrong results, because the existing state doesn't match the new query; use a new checkpoint and reprocess
- [ ] Spark migrates the state automatically
> Stateful changes are usually incompatible with existing checkpoints.
```

## Checklist
- [ ] Build the CDF demo and read all four `_change_type` values
- [ ] Compute an MRR delta per plan from the change feed
- [ ] Write (even if you can't run it) a Kafka bronze reader that keeps topic/partition/offset
- [ ] Implement sessionization in batch SQL with LAG + running SUM
- [ ] Explain stream-stream join state and watermarks in your notes
- [ ] Print `lastProgress` for a stream and explain each field you see
