---
id: p1-spark-internals
title: How Spark runs your code: jobs, stages, tasks, shuffles and skew
week: 2
minutes: 120
type: lesson
---
When a job is slow or fails in production, you need a vocabulary to debug it. "It's slow" isn't a diagnosis. "Stage 4 has one task reading 9 GB while the other 199 read 40 MB, so it's skewed on `customer_id`" is. This lesson gives you that vocabulary.

## From action to tasks

```mermaid
flowchart TD
  A["Action: df.write / count / display"] --> J["Job"]
  J --> S1["Stage 1: read + filter + partial aggregate (narrow)"]
  S1 -->|"shuffle: write by key, read by key"| S2["Stage 2: final aggregate (after shuffle)"]
  S2 -->|"shuffle"| S3["Stage 3: sort / join / write"]
  S1 --- T1["Task per input partition: 1 · 2 · 3 · … · n"]
  S2 --- T2["Task per shuffle partition"]
```

- **Job:** one per action, sometimes a few, because Spark may run small extra jobs, e.g. to compute broadcast tables.
- **Stage:** a chain of operations that can run **without moving data between executors**. Stage boundaries happen at **shuffles**.
- **Task:** the unit of work. **One task processes one partition** on one core. A stage with 400 partitions has 400 tasks. With 40 cores, it runs in about 10 "waves".
- **Partition:** a chunk of rows. When reading files, Spark aims for partitions of about 128 MB. After a shuffle, the number of partitions comes from `spark.sql.shuffle.partitions` (200 by default on classic compute; `auto` on serverless), which **AQE** then coalesces or splits based on real sizes.

Step through it again, this time paying attention to stage boundaries:

```viz
spark-cluster
```

## Narrow vs. wide transformations

| Narrow: no shuffle | Wide: shuffle |
|---|---|
| `select`, `withColumn`, `filter`, `cast`, `union`, `drop` | `groupBy().agg()`, `join` (non-broadcast), `distinct`, `orderBy`, `repartition`, window functions with `partitionBy` |
| Each output partition depends on **one** input partition | Each output partition needs rows from **many** input partitions |
| Pipelined together in one stage: fast | Data is written to disk, sent over the network, read back: slow |

So when you tune a query, the main question is: **how many shuffles, and how much data goes through them?** Filter and select columns *before* a shuffle to shrink it. Broadcast small tables to avoid one. Don't add `orderBy` or `repartition` you don't need.

## Partitions: too few, too many, just right

- **Too few** (e.g. 4 partitions on a 40-core cluster): most cores sit idle, and each task holds a huge amount of data and may **spill** to disk.
- **Too many** (e.g. 10,000 partitions of 100 KB): scheduling overhead dominates, and writing produces thousands of **tiny files**.
- **Target:** about 100–200 MB per partition, and at least 2–3× as many partitions as cores.

```python
df = spark.table("samples.tpch.lineitem")
# On classic compute, df.rdd.getNumPartitions() works. On serverless there's no RDD API,
# so check task counts in the query profile instead.
df.groupBy("l_suppkey").count().write.mode("overwrite").saveAsTable("workspace.default.supplier_counts")
```

| Function | What it does | When |
|---|---|---|
| `repartition(n)` / `repartition("col")` | Full shuffle into n partitions / by key | Rarely: to fix very skewed input or to cluster by a key before a write |
| `coalesce(n)` | Merges partitions **without** a shuffle (only reduces) | Producing fewer output files at the end |

> **Note:** On Databricks you rarely need either. AQE adjusts shuffle partitions, and Delta's **optimized writes** and **auto compaction** fix file sizes. Reach for manual repartitioning only after the profile shows a problem.

## Data skew

**Skew** means one key has far more rows than the others: one celebrity account, one giant customer, or `NULL`/`"unknown"` keys. All rows for a key go to **one** task, so that task runs for an hour while the other 199 finish in a minute. The stage only finishes when its slowest task does.

```viz
skew
```

How to recognise it:
- In the Spark UI or query profile, the task **duration and shuffle-read size** distribution shows one or a few tasks far above the median.
- The job sits at "199/200 tasks complete" for a long time.

Fixes, in the order to try them:
1. **Let AQE handle it.** Skew-join optimization is on by default: it splits oversized partitions in sort-merge joins.
2. **Filter out junk keys.** Null or "unknown" keys often cause the skew and shouldn't be joined anyway. Handle them separately.
3. **Broadcast** the other side if it's small. No shuffle means no skew.
4. **Salting:** add a random suffix (0–N) to the hot key on the big side and replicate the small side N times. This is a manual technique, and interviewers love asking about it.

## Spill, memory and the driver

- **Spill:** when a task's data doesn't fit in executor memory during a sort, aggregation or join, Spark writes it to local disk and reads it back. It still works, but slowly. Large spill numbers in the profile mean partitions are too big. Increase the partition count, or reduce the data going into the shuffle.
- **Executor out-of-memory (OOM):** usually skew, a huge broadcast, or exploding arrays.
- **Driver OOM:** almost always `collect()`/`toPandas()` on too much data, or broadcasting something large.

## Where to look: Spark UI vs. query profile

| Where | Available on | Shows |
|---|---|---|
| **Spark UI** (cluster → Spark UI, or the job link in a cell) | Classic clusters | Jobs, stages, tasks, task-time distribution, shuffle read/write, spill, SQL plan graph |
| **Query profile** ("See performance" under a cell, or Query History) | Serverless and SQL warehouses | Operator graph with rows, time and memory per operator, files/bytes read and pruned, spill |

Free Edition is serverless, so you'll use the **query profile**. In it, look for:
1. the operator with the most **time spent**
2. **rows** going in and out of joins, to catch fan-out
3. **files read vs. pruned** in scans, which shows whether data skipping is working
4. **spill** in sorts and aggregations

Exercise: run this cell, open its performance view, and find the scan, the shuffle exchange and the aggregation:

```python
from pyspark.sql import functions as F
display(
    spark.table("samples.tpch.lineitem")
         .filter(F.col("l_shipdate") >= "1997-01-01")
         .groupBy("l_returnflag", "l_linestatus")
         .agg(F.sum("l_extendedprice").alias("revenue"), F.count("*").alias("lines"))
)
```

## The performance checklist you'll use for years

When something is slow, ask in this order:
1. **Is it reading too much?** Missing filters, no data skipping, selecting `*`. Check bytes read in the scan.
2. **Is there an unnecessary or huge shuffle?** Check the exchanges. Could a small side be broadcast?
3. **Is it skewed?** Check the max task time vs. the median.
4. **Is it spilling?** Check spill size. Are partitions too large?
5. **Is it a Python UDF or a `collect()`?** Move logic into built-in functions.
6. **Is the table layout bad?** Thousands of tiny files, or no clustering on the filter column. You'll fix this with `OPTIMIZE` and liquid clustering in the Delta lessons.

> **On the job:** When you report a performance problem, include evidence: "Query profile shows the scan reads 1.2 TB and prunes 0 files. Filter column `event_date` isn't a clustering key. Proposal: `ALTER TABLE … CLUSTER BY (event_date)` + `OPTIMIZE`." A ticket like that gets approved on the spot.

> **Common mistake:** Raising the cluster size first. More executors don't help a skewed stage (one task is still the bottleneck) or a driver OOM. Diagnose first, then scale.

```quiz
Q: What creates a stage boundary?
- [ ] A filter
- [x] A shuffle (wide transformation)
- [ ] Every withColumn call
- [ ] Each Python cell
> Narrow transformations are pipelined into one stage. A shuffle ends the stage, because all the data must be redistributed first.

Q: A stage has 200 tasks. 199 finish in 30 seconds and one runs for 25 minutes. Most likely cause?
- [ ] Not enough executors
- [x] Data skew: one key holds most of the rows
- [ ] The driver is out of memory
- [ ] Too many partitions
> One huge partition means one long task. Adding executors doesn't help. Fix the skew: AQE, filter null keys, broadcast, salt.

Q: Which operations cause a shuffle? (choose all that apply)
- [x] `groupBy("customer_id").agg(...)`
- [ ] `filter(col("amount") > 0)`
- [x] `orderBy("created_at")`
- [x] Joining two large tables
- [ ] `withColumn("x", col("a") + 1)`
> Aggregations, sorts and big-to-big joins redistribute data by key. Filters and column expressions are narrow.

Q: On serverless compute, where do you look for per-operator time, rows and spill?
- [ ] The Spark UI
- [x] The query profile ("See performance")
- [ ] `df.rdd.getNumPartitions()`
- [ ] The driver logs
> Serverless doesn't expose the Spark UI or RDD APIs. The query profile is the equivalent.

Q: What does `coalesce(4)` do differently from `repartition(4)`?
- [x] It merges existing partitions without a full shuffle
- [ ] It sorts the data
- [ ] It can increase the number of partitions
- [ ] Nothing, they're identical
> `coalesce` only reduces partitions by merging neighbours, which is cheap. `repartition` performs a full shuffle and can increase or decrease.
```

## Checklist
- [ ] Explain job → stage → task → partition in your own words in your notes
- [ ] Classify ten transformations as narrow or wide
- [ ] Use the skew simulator and explain why salting works
- [ ] Open the query profile for a query and find the scan, the exchange and the aggregation
- [ ] Write the 6-step performance checklist in your notes
