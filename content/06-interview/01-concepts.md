---
id: int-concepts
title: Concept questions you must nail
week: 6
minutes: 180
type: interview
---
Answer each question **out loud** before opening the answer. If you ramble past 90 seconds, tighten it in your notes. Come back to this page every couple of weeks.

<details><summary>1. Why Delta Lake and not plain Parquet?</summary>

Parquet is a file format. Delta adds a **transaction log**, which turns a folder of files into a reliable table:
- **ACID transactions:** no partial writes, and readers never see half-done work
- **`MERGE`, `UPDATE` and `DELETE`** for upserts, CDC and GDPR deletes
- **schema enforcement and evolution**
- **time travel** for audits and rollback
- **file statistics and clustering** for data skipping
- **one table for both batch and streaming**
</details>

<details><summary>2. How does MERGE work, and what makes it slow?</summary>

It joins source to target on the merge condition to find the files containing matches. It rewrites only those files (or marks rows with deletion vectors), adds new files for inserts, and commits atomically.

It gets slow when:
- the target isn't clustered on the merge key, so too many files are touched
- the source is large or skewed

A correctness trap interviewers love: if **several source rows match the same target row**, an `UPDATE`/`DELETE` clause fails with `DELTA_MULTIPLE_SOURCE_ROW_MATCHING_TARGET_ROW_IN_MERGE`. (The check is skipped when the only matched clause is a single unconditional `DELETE`.) But duplicate source keys that **don't** match anything are silently **inserted twice** by `WHEN NOT MATCHED THEN INSERT`. Either way: deduplicate the source first.

Fixes: cluster the target on the key, deduplicate the source, add partition or date predicates to the `ON` clause.
</details>

<details><summary>3. What is a shuffle, and how do you deal with skew?</summary>

A shuffle redistributes rows across executors by key, for joins, `groupBy`, `distinct` and window functions. It means network and disk I/O, and it's usually the most expensive step.

**Skew** is when a few keys hold most rows, so a few tasks run far longer than the rest. To handle it:
- rely on AQE's skew-join handling
- broadcast the small side
- filter out the hot key and process it separately
- salt the key
</details>

<details><summary>4. What does a streaming checkpoint store? What if you lose it?</summary>

Source **offsets** (what each micro-batch read), **commit** markers, and **state** for aggregations and dedup.

If you lose it, the query can't resume. It starts over, either reprocessing everything (duplicates in an append sink) or from latest (data loss), depending on the source options. Checkpoints are tied to one query, so don't share them, and some query changes require a new checkpoint.
</details>

<details><summary>5. Batch vs. streaming: how do you choose?</summary>

Weigh freshness needs, data volume, cost and complexity. Incremental processing (streaming with `availableNow` on a schedule) gets you most of streaming's efficiency without always-on compute. Choose continuous streaming only when the business needs latency in seconds. Full batch is fine when data is small or logic changes often.
</details>

<details><summary>6. How do Unity Catalog permissions work?</summary>

There's a three-level namespace (catalog.schema.object), and privileges are inherited downward. Reading a table needs `USE CATALOG`, `USE SCHEMA` and `SELECT`. Owners have full control, so make groups the owners, not people.

Fine-grained control comes from **row filters**, **column masks** and tag-based policies. Everything is audited, and lineage is captured automatically.
</details>

<details><summary>7. Transformations vs. actions, and why laziness matters</summary>

Transformations build a plan and actions run it. Laziness lets Catalyst optimize the whole plan: predicate pushdown, column pruning, join reordering and choosing broadcast joins. It also means errors appear at the action, not on the line that caused them.
</details>

<details><summary>8. Why have a bronze layer at all?</summary>

**Replayability**: you can rebuild silver and gold after a bug or rule change without going back to the source. It also gives you an audit trail of exactly what arrived and when, and decouples ingestion from transformation.
</details>

<details><summary>9. Managed vs. external tables</summary>

**Managed:** Unity Catalog owns the storage location and lifecycle. Dropping the table deletes the data, and predictive optimization works.

**External:** you own the path. Dropping the table leaves the files. Use external tables when other systems must write the files, or for existing data.

A dropped Unity Catalog table can be recovered with `UNDROP TABLE` within a retention window (about 7 days). For managed tables that brings back the data; for external tables it restores the metadata (the files were never deleted).
</details>

<details><summary>10. Partitioning vs. liquid clustering</summary>

Partitioning physically splits data into folders by column value. It's great for very large tables with a low-cardinality filter column, but painful to change and prone to small files.

Liquid clustering co-locates similar values within files, can be changed without rewriting history, handles high-cardinality keys, and is the default recommendation for new tables.

Rule of thumb: **don't partition tables under ~1 TB.** Partitioning small tables creates small files and slows everything down. For Unity Catalog managed tables with predictive optimization enabled, `CLUSTER BY AUTO` lets Databricks choose clustering keys from your query patterns.
</details>

<details><summary>11. SCD Type 1 vs. Type 2</summary>

**Type 1** overwrites, so there's no history. **Type 2** keeps a row per version with validity dates and a current flag, so facts can be joined to the dimension **as it was** at event time. Implement it with a two-pass `MERGE`, or with AUTO CDC in pipelines.
</details>

<details><summary>12. Auto Loader vs. COPY INTO</summary>

Both load files incrementally and idempotently.
- **`COPY INTO`** is simple SQL, good for thousands of files and ad-hoc loads.
- **Auto Loader** is a streaming source that scales to millions of files, with schema inference, schema evolution and a rescued-data column.

Choose Auto Loader for continuous or large-scale ingestion.
</details>

<details><summary>13. How do you handle bad data in a pipeline?</summary>

Never silently drop it:
1. Keep everything in bronze.
2. Validate in silver with expectations.
3. Route failures to a **quarantine** table with the reason.
4. Alert when the failure rate crosses a threshold.
5. Fail the pipeline for rules that mean the data can't be trusted at all.

Report quality metrics alongside the data.
</details>

<details><summary>14. How does Structured Streaming achieve exactly-once?</summary>

It needs three things together:
- **replayable sources**: offsets are tracked in the checkpoint
- **deterministic processing**
- **idempotent or transactional sinks**: Delta commits each micro-batch atomically and records the batch ID, so a retried batch isn't written twice

For `foreachBatch` sinks, you must make the write idempotent yourself. Either `MERGE` on the **business key** (re-applying the same batch then changes nothing), or set the Delta writer options `txnAppId` (a stable ID for the query) and `txnVersion` (the `batch_id`), so Delta skips a batch it has already committed.
</details>

<details><summary>15. Serverless vs. classic compute: when would you use each?</summary>

**Serverless:**
- Databricks manages the machines; it starts in seconds; no idle cost; little tuning
- runs Spark Connect: no RDDs or `sparkContext`, no `cache()`, no custom JVM libraries

**Classic clusters:**
- full control: node types, init scripts, Scala/RDD code, GPUs, spot instances
- can be cheaper for large, steady, well-tuned workloads

Default to serverless; choose classic for a specific need.
</details>

<details><summary>16. What do Photon and AQE do?</summary>

**Photon** is a vectorized C++ execution engine that runs SQL and DataFrame operations much faster than the JVM engine. It's on by default in serverless and SQL warehouses.

**AQE (Adaptive Query Execution)** re-optimizes a query **at runtime** using real statistics:
- coalesces small shuffle partitions
- switches sort-merge joins to broadcast joins when a side turns out small
- splits skewed partitions
</details>

<details><summary>17. What are deletion vectors?</summary>

Instead of rewriting a whole Parquet file to delete or update a few rows, Delta writes a small file marking which rows are deleted. Reads skip those rows; a later `OPTIMIZE` or rewrite physically removes them. Result: much faster `MERGE`, `UPDATE` and `DELETE`, at a small read cost until compaction.
</details>

<details><summary>18. OPTIMIZE vs. VACUUM</summary>

- **`OPTIMIZE`** compacts small files into larger ones (and clusters data if the table has clustering keys). The data is unchanged, but it's a new table version.
- **`VACUUM`** physically deletes data files no longer referenced by any version within the retention period (7 days by default). It saves storage but limits time travel.

**Predictive optimization** runs both automatically on managed tables.
</details>

<details><summary>19. Streaming table vs. materialized view in declarative pipelines</summary>

- A **streaming table** processes each input row **once**, incrementally. Use it for append-only ingestion (Auto Loader, Kafka) and for AUTO CDC targets.
- A **materialized view** always reflects the **current result** of its query, recomputing incrementally when possible. Use it for joins and aggregations whose inputs can change (updates, late data, SCD2 dimensions).

Common mistake: a streaming table over an aggregate whose inputs get updated, which produces stale or wrong results.
</details>

<details><summary>20. What is a watermark?</summary>

A watermark tells a stateful streaming query how late data can arrive: "event time max seen minus 10 minutes". Spark keeps state (open windows, dedup keys, join buffers) only until the watermark passes, then emits final results and drops state. Without one, state grows forever. Data later than the watermark is dropped, so choose it from real lateness measurements.
</details>

<details><summary>21. How do you make a batch pipeline idempotent?</summary>

Running it twice must give the same result as running it once:
- **`MERGE`** on a business key instead of `INSERT`
- **`replaceWhere`** / `INSERT OVERWRITE` for a specific partition or date range
- `COPY INTO` / Auto Loader, which track already-loaded files
- deterministic logic: no `current_timestamp()` in keys, stable dedupe order

Test it: run twice and compare counts.
</details>

<details><summary>22. How do you handle late-arriving data?</summary>

- **Streaming:** watermarks sized to real lateness; late rows beyond it go to a side path or are reprocessed.
- **Batch:** recompute a rolling window (e.g. the last 3 days) each run, or use materialized views that refresh correctly when inputs change.
- **Dimensions:** an unknown member (-1) for facts arriving before their dimension row, fixed up later, or a point-in-time join recomputed in an MV.
- **Communication:** show "data complete through" on dashboards.
</details>

<details><summary>23. Change data feed vs. AUTO CDC</summary>

- **AUTO CDC** (in pipelines) **consumes** a CDC feed from a source system and applies it to a target as SCD1 or SCD2, handling ordering (`SEQUENCE BY`) and deletes.
- **Change data feed** makes a Delta table **emit** its own row-level changes (`insert`, `update_preimage`, `update_postimage`, `delete`), so downstream consumers can process only changes, via `table_changes()` or `readChangeFeed`.
</details>

<details><summary>24. How do you deploy Databricks code to production?</summary>

"Code lives in Git. Changes go through PRs with unit tests and `databricks bundle validate` in CI. On merge to main, CI deploys the bundle to the prod target, authenticated as a service principal, ideally with OIDC federation. Prod jobs run as that service principal. Nobody deploys prod by hand. Rollback is a git revert, plus Delta `RESTORE` if data was affected."
</details>

<details><summary>25. How would you share data with another company?</summary>

**Delta Sharing**: an open protocol for sharing live tables (and views, volumes, models) without copying. The recipient can use Databricks or other tools. It's governed and audited in Unity Catalog. For joint analysis where neither party may see the other's raw data, **clean rooms**.
</details>

<details><summary>26. A query is slow. Walk me through how you'd investigate.</summary>

1. Reproduce with the result cache off.
2. Open the **query profile**: find the most expensive operator.
3. Check **bytes read vs. files pruned** (layout/clustering), **shuffle size** (joins, aggregations), **skew** (one long task), **spill**.
4. Check what changed (data volume, code, plan).
5. Fix **one** thing: a filter on raw columns, clustering, broadcast, pre-aggregation.
6. Measure again and record before/after.
</details>

<details><summary>27. What is a broadcast join, and when does it go wrong?</summary>

The small table is copied to every executor, so the big table joins locally without a shuffle. Spark does it automatically below a size threshold (and AQE can switch at runtime), or when you hint `broadcast()`. It goes wrong when the "small" side isn't small: memory pressure or driver OOM. Don't force-broadcast tables that grow.
</details>

<details><summary>28. What's a data contract, and why do data teams care?</summary>

An agreement between a data producer and its consumers on schema, meaning, freshness, quality rules and how changes are announced. It turns surprise breaking changes (renamed columns, changed meanings) into managed ones. Enforce it with expectations and schema evolution settings, not just documentation.
</details>

<details><summary>29. (ML) How do you prevent train/serve skew and leakage?</summary>

- **Skew:** one shared feature function or feature table, used by training and inference; test that both produce identical features.
- **Leakage:** every feature must be known at prediction time, so use point-in-time joins; split by time; mature labels; distrust suspiciously good metrics.
</details>

<details><summary>30. (Analyst) Why use a semantic layer / metric views?</summary>

Metrics defined **once** (with per-measure filters and correct ratio aggregation) and used everywhere: dashboards, Genie, notebooks, BI tools. It ends "which revenue is right?" debates, makes ratios correct at any grain, and governs metrics with Unity Catalog permissions and lineage.
</details>

## Rapid-fire check

```quiz
Q: Which statement about duplicate keys in a MERGE source is correct?
- [x] Duplicates that match one target row in an UPDATE clause raise an error; unmatched duplicates are inserted twice
- [ ] Delta always deduplicates the source automatically
- [ ] Duplicates are always an error
> Deduplicate the source before every MERGE.

Q: A team wants to partition a 50 GB table by customer_id. What do you recommend?
- [ ] Partition by customer_id
- [x] Don't partition: use liquid clustering on customer_id (or CLUSTER BY AUTO)
- [ ] Partition by customer_id and Z-order by date
> Small tables plus high-cardinality partitions mean thousands of tiny files.

Q: Your foreachBatch writes to Delta with append. A batch is retried after a failure. How do you avoid duplicates?
- [x] MERGE on the business key, or set txnAppId/txnVersion so Delta skips already-committed batches
- [ ] Use a bigger cluster
- [ ] Increase the trigger interval
> foreachBatch makes you responsible for idempotency.

Q: Which is NOT available on serverless compute?
- [ ] Spark SQL
- [ ] DataFrame API
- [x] sparkContext / RDD APIs
- [ ] Delta Lake
> Serverless runs Spark Connect: DataFrame and SQL APIs only.
```

## Checklist
- [ ] Answer questions 1–7 out loud before opening the answers
- [ ] Answer questions 8–14 the same way
- [ ] Answer questions 15–30 the same way
- [ ] Rewrite every answer you fumbled in your own words in your notes
- [ ] Do a mock interview with a friend, or ask Claude to interview you
