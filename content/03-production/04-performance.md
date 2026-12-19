---
id: p3-performance
title: Performance tuning in practice: measure, change one thing, measure again
week: 10
minutes: 150
type: lesson
workspace: SQL editor=/sql/editor
---
You learned the vocabulary in "How Spark runs your code": stages, shuffles, skew, spill. This lesson is the **practice**: a tuning workflow, the levers Databricks gives you, and a real experiment with numbers for your README.

## The tuning workflow

```mermaid
flowchart LR
  A["1 Reproduce: same query, same data, cache off"] --> B["2 Measure: query profile: time, bytes read, files pruned, shuffle, spill"]
  B --> C["3 Find the biggest cost: one operator usually dominates"]
  C --> D["4 Change ONE thing"]
  D --> E["5 Measure again, record before/after"]
  E -->|"not good enough"| C
```

The rules:
- **Never tune without a measurement.** Guesses are wrong more often than you'd think.
- **Change one thing at a time.** Otherwise you don't know what helped.
- **Record numbers, not adjectives.** "1.2 GB → 40 MB read" beats "much faster".

## Where time goes, and the fix for each

| Symptom in the profile | Likely cause | Fix |
|---|---|---|
| Huge **bytes read**, ~0 files pruned | No data skipping on the filter columns | Liquid clustering on filter/join columns; filter on raw columns, not functions of them |
| Thousands of tiny files, slow listing | Small files from frequent appends/streams | `OPTIMIZE`, optimized writes / auto compaction, predictive optimization |
| Big **shuffle** before a join | Big-to-big join, or a small side not broadcast | Filter and select columns before the join; broadcast the small side; check join keys |
| One task far longer than the rest | **Skew** | AQE skew handling (on by default); handle NULL/"unknown" keys separately; salting |
| **Spill** in sort/aggregate | Partitions too large for memory | Reduce data before the shuffle; let AQE pick partitions; bigger compute as a last resort |
| Python UDF dominates | Row-at-a-time Python | Built-in functions; if not possible, a pandas (vectorized) UDF |
| Same expensive query repeatedly | No reuse | A materialized view or aggregate table; rely on caches (below) |
| Rows multiply after a join | Fan-out from duplicate keys | Fix the join or dedupe the dimension (a correctness bug, not a tuning task!) |

## The experiment: does clustering help?

Make a test table big enough, and with **small target files**, so pruning is visible even on Free Edition:

```python
from pyspark.sql import functions as F

big = (spark.range(0, 30_000_000)
       .withColumn("customer_id", (F.rand(seed=1) * 100_000).cast("int"))
       .withColumn("event_date", F.expr("date_add('2024-01-01', CAST(rand(2) * 730 AS INT))"))
       .withColumn("amount", F.round(F.rand(seed=3) * 500, 2).cast("decimal(10,2)")))

spark.sql("CREATE SCHEMA IF NOT EXISTS workspace.perf")
(big.writeTo("workspace.perf.events_unclustered")
    .tableProperty("delta.targetFileSize", "32mb")   # a table property, not a write option
    .createOrReplace())
```

```sql
CREATE OR REPLACE TABLE workspace.perf.events_clustered
CLUSTER BY (customer_id)
TBLPROPERTIES ('delta.targetFileSize' = '32mb')
AS SELECT * FROM workspace.perf.events_unclustered;

OPTIMIZE workspace.perf.events_clustered;

DESCRIBE DETAIL workspace.perf.events_unclustered;   -- numFiles
DESCRIBE DETAIL workspace.perf.events_clustered;     -- numFiles, clusteringColumns
```

Then in the [SQL editor](ws:/sql/editor):

```sql
SET use_cached_result = false;   -- otherwise the second run is served from the result cache

SELECT SUM(amount) FROM workspace.perf.events_unclustered WHERE customer_id = 4242;
SELECT SUM(amount) FROM workspace.perf.events_clustered   WHERE customer_id = 4242;
```

Open each query's **profile** and compare **files read / pruned** and **bytes read**. The clustered table should read a small fraction of the files. Wall-clock time on small serverless queries is noisy, so **bytes read and files pruned** are the numbers to put in your README.

> **Note:** **Predictive optimization** may run `OPTIMIZE` on your managed tables in the background, so the "unclustered" table might get compacted between your measurements. Check `DESCRIBE HISTORY` for operations you didn't run, and take before/after measurements close together.

Now repeat with a filter on `event_date`, which isn't a clustering key. Pruning disappears on both tables. Clustering only helps the columns you cluster by, which is why you choose keys from your **most common filters and joins**.

## Caching on Databricks

| Cache | Where | Notes |
|---|---|---|
| **Query result cache** | SQL warehouses | Identical query + unchanged data → instant result. Disable with `SET use_cached_result = false` when benchmarking |
| **Disk cache** | Local SSDs of compute | Automatically caches remote Parquet data after the first read. No code needed |
| `df.cache()` / `persist()` | Spark memory on classic clusters | **Not supported on serverless.** On classic, only worth it when a DataFrame is reused several times in one job, and `unpersist()` afterwards |

## Compute levers

**SQL warehouses** (dashboards, SQL editor, BI tools):
- **Size** (2X-Small … 4X-Large) sets resources **per query**. A bigger size makes **individual heavy queries** faster.
- **Scaling** (min/max clusters) handles **concurrency**. More clusters let more simultaneous users run without queueing.
- **Serverless** warehouses start in seconds and auto-stop when idle. Set a short auto-stop to save cost.
- Free Edition gives you one 2X-Small warehouse: fine for learning, and a reason not to benchmark absolute times.

**Jobs and notebooks:**
- **Serverless** is the default and needs no tuning. Performance-optimized vs. standard mode trades startup speed against cost.
- On **classic** compute you'd choose node types, autoscaling ranges and spot instances. The cost lesson (DE track) covers this.

## Engine features that work for you

- **Photon:** vectorized C++ execution, on by default in serverless and SQL warehouses. Look for `Photon` operators in plans. Operators that fall back (e.g. some Python UDFs) show up as non-Photon in the profile.
- **AQE (Adaptive Query Execution):** re-plans at runtime. It coalesces small shuffle partitions, switches to broadcast joins when a side turns out small, and splits skewed partitions.
- **Predictive optimization:** automatically runs `OPTIMIZE`, `VACUUM` and `ANALYZE` on managed tables when worthwhile.
- **Deletion vectors:** faster `MERGE`/`UPDATE`/`DELETE`.
- **Dynamic file pruning:** skips files on the big side of a join using values from the small side.

## Find bottlenecks in your flagship

Run your pipeline, then:
1. Open the pipeline update and click the slowest flow. Its **query profile** shows operator times.
2. Open the dashboard and click a widget's query in **Query History**. Find its profile and look for full scans of `fact_orders`.
3. If dashboard queries always filter by date, consider `CLUSTER BY (date_key)` on `fact_orders`. Materialized views support `CLUSTER BY` in their definition. Measure before and after.

> **On the job:** The most valuable performance work is usually boring: a missing filter, a join that fans out, a dashboard query reading a 2 TB table to show yesterday's numbers, a job running on a cluster 4× too big. Look for **waste** before you look for tricks.

> **Common mistake:** Using `repartition(1000)` or bigger clusters to "make it faster" without reading the profile. A skewed or fan-out query stays slow at any size, just more expensive.

```quiz
Q: The profile of a slow query shows 1.4 TB read and 0 files pruned for `WHERE event_date = '2026-03-01'`. What's the most promising fix?
- [ ] A larger SQL warehouse
- [x] Liquid clustering on event_date (and OPTIMIZE), so files can be skipped
- [ ] cache() the table
- [ ] More shuffle partitions
> The query reads everything because the layout doesn't allow skipping. Fix the layout.

Q: You benchmark a query twice and the second run takes 50 ms. What probably happened?
- [x] The result cache returned the previous result
- [ ] Photon compiled the query
- [ ] The table was optimized in between
> Disable the result cache (`SET use_cached_result = false`) when measuring.

Q: Many analysts run dashboards at 9 a.m. and queries queue. Which warehouse setting helps most?
- [ ] A bigger size (e.g. Large instead of Small)
- [x] More clusters (max scaling) to handle concurrency
- [ ] A longer auto-stop
> Size speeds up individual queries; scaling out handles many simultaneous queries.

Q: On serverless compute, `df.cache()` raises an error. What should you rely on instead?
- [x] The automatic disk cache, and materializing reused results as tables or materialized views
- [ ] persist(StorageLevel.MEMORY_ONLY)
- [ ] Broadcasting the DataFrame
> Serverless doesn't support cache()/persist(). Reuse through tables or MVs, and let the disk cache work.
```

## Checklist
- [ ] Create the unclustered and clustered test tables with small target files
- [ ] Compare bytes read and files pruned in the query profile for the same customer filter
- [ ] Repeat with a non-clustering column and explain the difference
- [ ] Find the slowest flow in your flagship pipeline and read its profile
- [ ] Write a before/after note with real numbers for your README
