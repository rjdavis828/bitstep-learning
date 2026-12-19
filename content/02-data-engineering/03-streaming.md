---
id: p2-streaming
title: Structured Streaming: checkpoints, watermarks and foreachBatch upserts
week: 5
minutes: 150
type: lesson
---
Structured Streaming treats a stream as an **unbounded table**: rows keep getting appended to the input, and your query's result is kept up to date. You write normal DataFrame code. Spark runs it as a series of **micro-batches**, each processing the new rows since the last one. Even if your company never runs "real-time" pipelines, you'll use streaming for **incremental processing**: only handling what's new.

## The checkpoint is the stream's memory

Every stream has a **checkpoint location** containing:
- **`offsets/`**: before a batch runs, Spark writes down exactly what input it will read, e.g. "files 41–45" or "Kafka offsets 1000–1500" or "Delta versions 12–14"
- **`commits/`**: after the batch's output is written, Spark marks the batch done
- **`state/`**: running aggregates, deduplication keys and join buffers for stateful queries
- **`sources/`**: source-specific progress, such as Auto Loader's file list

Step through it, then crash a batch midway and restart:

```viz
streaming-checkpoint
```

**Exactly-once** results need three things working together:
1. A **replayable source**: one that can re-read the same input for a batch. Files, Delta tables and Kafka (within retention) qualify. An HTTP endpoint you poll doesn't.
2. The **checkpoint**, so a failed batch is re-run with exactly the same input.
3. An **idempotent sink**. The Delta sink records each stream's batch IDs in the table's commit log, so a re-run batch that already committed is skipped instead of written twice.

Break any of the three and you get duplicates or data loss.

## Bronze → silver as a stream

This builds the lab silver table from the lab bronze table you made with Auto Loader:

```python
from pyspark.sql import functions as F

CKPT = "/Volumes/workspace/stream_lab/checkpoints"

silver = (spark.readStream.table("workspace.stream_lab.orders_bronze")       # a Delta table as a streaming source
    .withColumn("order_ts", F.to_timestamp("order_ts"))
    .withColumn("updated_ts", F.to_timestamp("updated_ts"))
    .filter(F.col("customer_id").isNotNull() & (F.col("quantity") > 0))
    .withWatermark("updated_ts", "3 days")
    .dropDuplicatesWithinWatermark(["order_id", "status"])      # drops re-sent copies of the same event
    .withColumn("amount", (F.col("quantity") * F.col("unit_price")).cast("decimal(12,2)"))
    .select("order_id", "customer_id", "product_id", "quantity", "unit_price", "amount",
            "status", "order_ts", "updated_ts", "_ingested_at"))

(silver.writeStream
    .option("checkpointLocation", f"{CKPT}/orders_events_silver")
    .trigger(availableNow=True)
    .toTable("workspace.stream_lab.order_events")
    .awaitTermination())

display(spark.sql("SELECT status, COUNT(*) FROM workspace.stream_lab.order_events GROUP BY ALL"))
```

This produces an **event table**: every status change of every order is a row, and re-sent duplicates are removed. But consumers usually want **one row per order with its latest status**. Appending can't do that. You need an **upsert**, which comes later in this lesson.

## Watermarks: how late is too late?

Events arrive **out of order**. An order updated at 10:00 might reach you after one updated at 10:05, because of retries, mobile clients offline, or batch exports. Stateful operations (windows, deduplication, stream-stream joins) must keep state for "groups that might still receive data". Without a limit, that state grows forever.

A **watermark** sets the limit: *watermark = max event time seen − allowed lateness*. Data older than the watermark is considered too late. It's dropped from stateful operations, and state older than the watermark is cleaned up. Try different lateness values:

```viz
watermark
```

```python
from pyspark.sql import functions as F
CKPT = "/Volumes/workspace/stream_lab/checkpoints"
# orders per 1-hour window of order time, tolerating 2 hours of lateness
hourly = (spark.readStream.table("workspace.stream_lab.order_events")
    .filter("status = 'placed'")
    .withWatermark("order_ts", "2 hours")
    .groupBy(F.window("order_ts", "1 hour"))
    .agg(F.count("*").alias("orders"), F.sum("amount").alias("revenue"))
    .select(F.col("window.start").alias("hour_start"), "orders", "revenue"))

(hourly.writeStream
    .outputMode("append")              # emit each window once, when the watermark passes its end
    .option("checkpointLocation", f"{CKPT}/hourly_orders")
    .trigger(availableNow=True)
    .toTable("workspace.stream_lab.hourly_orders")
    .awaitTermination())
```

Query `hourly_orders` and you'll notice the most recent hours are missing. In append mode, a window is written only once the watermark has passed its end, and that only happens when later data arrives. Generate another batch, rerun, and those hours appear. This is the latency vs. completeness trade-off in action.

> **Note:** A watermark doesn't delete rows from your **table**. It only affects **stateful operators**: windows, dedup, joins. A plain `filter` + `select` stream has no state and no use for a watermark.

| Output mode | Emits | Use with |
|---|---|---|
| `append` (default) | Only new final rows; windows emitted once, after the watermark passes | Inserts, windowed aggregations with a watermark |
| `update` | Rows that changed since the last batch | Aggregations written via `foreachBatch` + MERGE |
| `complete` | The whole result table every batch | Small aggregations only |

## Triggers

| Trigger | Behaviour | Typical use |
|---|---|---|
| `availableNow=True` | Process everything available (in one or more batches), then stop | Scheduled incremental jobs. **Serverless supports this** |
| `processingTime="1 minute"` | Run a micro-batch every minute, forever | Always-on low-latency pipelines on classic compute |
| default (no trigger) | Next batch starts as soon as the previous ends | Lowest latency, highest cost |
| `realTime` / continuous | Sub-second, specialised | Rare; specific use cases |

Most "streaming" pipelines in companies are `availableNow` on a schedule (every 5 minutes, hourly or daily): the cost of batch with the incremental guarantees of streaming.

## foreachBatch + MERGE: upserts from a stream

A streaming write can only **append**, unless you take control of each micro-batch with `foreachBatch`. That function receives each micro-batch as a normal DataFrame, so you can `MERGE` it into a Delta table. This is the standard pattern for "keep one current row per key" in hand-written streams:

```python
from delta.tables import DeltaTable
from pyspark.sql import Window, functions as F
CKPT = "/Volumes/workspace/stream_lab/checkpoints"

spark.sql("""
  CREATE TABLE IF NOT EXISTS workspace.stream_lab.orders_current (
    order_id STRING, customer_id BIGINT, product_id BIGINT, quantity BIGINT,
    unit_price DECIMAL(10,2), amount DECIMAL(12,2), status STRING,
    order_ts TIMESTAMP, updated_ts TIMESTAMP)
""")

def upsert_latest(batch_df, batch_id):
    # 1) a micro-batch can contain several updates for one order: keep only the latest
    latest = (batch_df
        .withColumn("rn", F.row_number().over(Window.partitionBy("order_id").orderBy(F.desc("updated_ts"))))
        .filter("rn = 1").drop("rn", "_ingested_at"))
    # 2) merge, and never let an older event overwrite a newer one (out-of-order safety)
    (DeltaTable.forName(batch_df.sparkSession, "workspace.stream_lab.orders_current").alias("t")
        .merge(latest.alias("s"), "t.order_id = s.order_id")
        .whenMatchedUpdateAll(condition="s.updated_ts > t.updated_ts")
        .whenNotMatchedInsertAll()
        .execute())

(spark.readStream.table("workspace.stream_lab.order_events")
    .writeStream
    .foreachBatch(upsert_latest)
    .option("checkpointLocation", f"{CKPT}/orders_current")
    .trigger(availableNow=True)
    .start()
    .awaitTermination())

display(spark.sql("SELECT status, COUNT(*) AS orders FROM workspace.stream_lab.orders_current GROUP BY ALL"))
```

Three details that make this production-quality:
1. **Dedupe inside the batch.** Otherwise MERGE fails with "multiple source rows matched".
2. **The `s.updated_ts > t.updated_ts` condition** makes it safe against out-of-order and replayed events. Applying the same batch twice changes nothing.
3. **Idempotency.** `foreachBatch` gives *at-least-once* guarantees: after a crash, a batch can run again. A MERGE like this one produces the same result on a re-run. A plain `append` inside `foreachBatch` would duplicate.

> **Tip:** In the next lessons, declarative pipelines' **AUTO CDC** does exactly this (dedupe within batch, sequence by a column, handle out-of-order and deletes) in four lines. Knowing the hand-written version is what lets you debug it, and it's a very common interview question.

## Stream-static joins

Enriching a stream with a lookup table is common:

```python
products = spark.read.csv("/Volumes/workspace/bronze/landing/products/", header=True, inferSchema=True)
enriched = spark.readStream.table("workspace.stream_lab.order_events").join(products, "product_id", "left")
```

The static side is re-read for **each micro-batch**, so changes to products show up in new batches but **don't update already-written rows**. Joining two streams is possible too, but needs watermarks on both sides to bound the state.

## Reading a Delta table that gets updated

A Delta streaming source expects **append-only** input. If someone runs `UPDATE`, `DELETE` or `MERGE` on the source table, the stream fails, because it can't express "this old row changed". Options:
- `.option("skipChangeCommits", "true")`: ignore commits that update or delete existing rows. Only new appends flow through.
- Read the table's **change data feed** (`readChangeFeed`) to get inserts, updates and deletes as rows.
- Use declarative pipelines, which handle these cases for you.

## Batch vs. streaming

| | Batch | Streaming (incremental) |
|---|---|---|
| Processes | Everything, every run (or a date range you compute) | Only new data, tracked by the checkpoint |
| Latency | Minutes to hours | Seconds to minutes, or scheduled with `availableNow` |
| Complexity | Low | Checkpoints, state, late data |
| Choose when | Small data, full recomputes are cheap, logic changes often | Large or continuous input, freshness matters, recompute is costly |

> **On the job:** "The stream is stuck / slow / producing duplicates" tickets are common. Check in this order:
> 1. Was the checkpoint deleted or shared between two streams? Never share one.
> 2. Is the source being updated (needs `skipChangeCommits` or CDF)?
> 3. Is state growing because there's no watermark?
> 4. Is the sink idempotent (MERGE, not append, inside `foreachBatch`)?

```quiz
Q: A micro-batch's offsets were written but the job crashed before the commit. What happens on restart?
- [ ] That batch is skipped
- [x] The same batch is re-run with exactly the same input range
- [ ] The stream starts over from the beginning
> offsets/ without commits/ means "planned but not confirmed". The engine replays it; an idempotent sink prevents duplicates.

Q: What does a watermark of "3 days" on event_time do in a dedup query?
- [ ] Deletes rows older than 3 days from the target table
- [x] Keeps dedup state for about 3 days past the latest event; duplicates arriving later aren't caught
- [ ] Delays every output by 3 days
> The watermark bounds state. It's a trade-off between memory and how late a duplicate can still be detected.

Q: Why must the function passed to foreachBatch be idempotent?
- [x] After a failure, the same batch can be passed to it again
- [ ] foreachBatch runs every batch twice
- [ ] Delta requires it for schema evolution
> foreachBatch is at-least-once. MERGE with a sequencing condition is safe to repeat; a plain append isn't.

Q: Which are required for exactly-once streaming results? (choose all that apply)
- [x] A replayable source
- [x] A checkpoint
- [x] An idempotent or transactional sink
- [ ] A processingTime trigger
> The trigger only affects when batches run.

Q: Your stream reads a Delta table, and someone ran a DELETE on that table. The stream now fails. A quick fix that keeps appends flowing?
- [x] `.option("skipChangeCommits", "true")` on the readStream
- [ ] Delete the checkpoint
- [ ] Switch to outputMode("complete")
> Delta streaming sources expect append-only input. skipChangeCommits ignores update/delete commits, or you can read the change data feed.
```

## Checklist
- [ ] Stream lab bronze into `stream_lab.order_events` with filtering and dedup within a watermark
- [ ] Use the checkpoint simulator to crash and restart a batch, and explain why there are no duplicates
- [ ] Build the hourly windowed aggregation with a watermark in append mode
- [ ] Build `orders_current` with `foreachBatch` + MERGE and explain each of its three safety details
- [ ] Run the generator again, rerun every stream, and confirm `orders_current` has one row per order
- [ ] Open the checkpoint folder in the volume and find `offsets/` and `commits/`
- [ ] In your notes, explain what happens if a checkpoint is deleted
