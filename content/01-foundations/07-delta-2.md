---
id: p1-delta-2
title: Delta Lake II: MERGE, schema evolution, OPTIMIZE and liquid clustering
week: 3
minutes: 135
type: lesson
workspace: SQL editor=/sql/editor
---
`MERGE` is the most important write statement in data engineering: upserts, change data capture, slowly changing dimensions and deduplicated loads all use it. File layout (`OPTIMIZE`, clustering) is the most important performance lever. This lesson covers both in depth.

## MERGE: upserts in one atomic statement

First load the zone lookup into a properly typed table:

```sql
CREATE OR REPLACE TABLE workspace.nyc_taxi.zones (
  location_id  INT NOT NULL,
  borough      STRING,
  zone         STRING,
  service_zone STRING,
  updated_at   TIMESTAMP
);

INSERT INTO workspace.nyc_taxi.zones
SELECT CAST(LocationID AS INT), Borough, Zone, service_zone, current_timestamp()
FROM read_files('/Volumes/workspace/nyc_taxi/raw/taxi_zone_lookup.csv', format => 'csv', header => true);
```

Watch how MERGE pairs source and target rows before running it for real:

```viz
merge
```

Now apply a batch of changes: one existing zone changed, one unchanged, one new zone.

```sql
CREATE OR REPLACE TEMP VIEW zone_updates AS
SELECT * FROM VALUES
  (1,   'EWR',       'Newark Airport (renamed)', 'EWR'),
  (2,   'Queens',    'Jamaica Bay',              'Boro Zone'),
  (999, 'Manhattan', 'Brand New Zone',           'Yellow Zone')
AS t(location_id, borough, zone, service_zone);

MERGE INTO workspace.nyc_taxi.zones AS t
USING zone_updates AS s
  ON t.location_id = s.location_id
WHEN MATCHED AND NOT (t.zone <=> s.zone AND t.borough <=> s.borough AND t.service_zone <=> s.service_zone) THEN
  UPDATE SET zone = s.zone, borough = s.borough, service_zone = s.service_zone, updated_at = current_timestamp()
WHEN NOT MATCHED THEN
  INSERT (location_id, borough, zone, service_zone, updated_at)
  VALUES (s.location_id, s.borough, s.zone, s.service_zone, current_timestamp());
```

The result shows `num_updated_rows = 1` and `num_inserted_rows = 1`. The unchanged row wasn't touched, because of the `WHEN MATCHED AND …` condition. Skipping no-op updates matters: it avoids rewriting files and keeps `updated_at` honest.

### The anatomy of a MERGE

```text
MERGE INTO target USING source ON <match condition>
WHEN MATCHED [AND cond] THEN UPDATE SET … | DELETE           -- row exists on both sides
WHEN NOT MATCHED [BY TARGET] [AND cond] THEN INSERT …         -- only in source: new row
WHEN NOT MATCHED BY SOURCE [AND cond] THEN UPDATE … | DELETE  -- only in target: missing from source
```

- You can have several `WHEN MATCHED` clauses. They're evaluated in order, and the first one whose condition is true wins. A common CDC example: `WHEN MATCHED AND s.op = 'DELETE' THEN DELETE` followed by `WHEN MATCHED THEN UPDATE SET *`.
- `UPDATE SET *` and `INSERT *` map columns by name, which is convenient when source and target have the same schema.
- `WHEN NOT MATCHED BY SOURCE THEN DELETE` turns MERGE into a **full sync**: target rows missing from the source are deleted. Only use it when the source is a **complete** snapshot. With an incremental batch, it deletes everything that didn't change!

### Three MERGE traps that cause real incidents

**1. Duplicate keys in the source.**
- If two source rows match the **same target row** in an `UPDATE`/`DELETE` clause, MERGE fails with `DELTA_MULTIPLE_SOURCE_ROW_MATCHING_TARGET_ROW_IN_MERGE`. Delta can't decide which update wins.
- If the duplicates are **new keys**, nothing fails: an insert-only MERGE happily inserts **both**, and you now have duplicates in the target. That's worse, because it's silent.

Always deduplicate the source to one row per key first:

```sql
MERGE INTO target t
USING (
  SELECT * FROM updates
  QUALIFY ROW_NUMBER() OVER (PARTITION BY id ORDER BY updated_at DESC) = 1
) s
ON t.id = s.id
WHEN MATCHED THEN UPDATE SET *
WHEN NOT MATCHED THEN INSERT *;
```

**2. NULLs in change detection.** `t.zone <> s.zone` is `NULL`, not true, when either side is `NULL`. So a change from `NULL` to `'Queens'` would **never** be applied. Use the null-safe equality operator `<=>` (as above), or `IS DISTINCT FROM`.

**3. Merging the whole target every time.** MERGE joins the source against the target. If the target is 2 TB and the source covers yesterday only, add a predicate that limits the target side, so Delta can skip files: `ON t.id = s.id AND t.event_date >= current_date() - INTERVAL 3 DAYS`. This is only safe if you know matches can't be older than that.

### How MERGE executes

1. Join source to target on the condition to find **which target files** contain matched rows.
2. Rewrite only those files, or with deletion vectors, mark the old rows as deleted and write the new versions.
3. Write new files for inserted rows.
4. Commit everything as **one** version.

The cost is dominated by step 1, the join, and by how many files contain matched rows. Clustering the target on the merge key makes matches land in fewer files.

## Schema evolution

New columns are rejected by default (schema enforcement). Opt in when you mean it:

```python
from pyspark.sql import functions as F

scratch = spark.table("workspace.nyc_taxi.zones")
scratch.write.mode("overwrite").saveAsTable("workspace.nyc_taxi.zones_scratch")

with_flag = scratch.withColumn("is_airport", F.col("service_zone") == "Airports")

# 1) see it fail
try:
    with_flag.write.mode("append").saveAsTable("workspace.nyc_taxi.zones_scratch")
except Exception as e:
    print("Rejected:", str(e)[:200])

# 2) opt in
(with_flag.write.mode("append")
 .option("mergeSchema", "true")
 .saveAsTable("workspace.nyc_taxi.zones_scratch"))

spark.table("workspace.nyc_taxi.zones_scratch").printSchema()   # is_airport added; old rows have NULL
```

| Change | How |
|---|---|
| Add a column | `ALTER TABLE t ADD COLUMN c TYPE`, or `mergeSchema` on write, or `MERGE WITH SCHEMA EVOLUTION INTO …` |
| Rename / drop a column | `ALTER TABLE t RENAME COLUMN a TO b` / `DROP COLUMN c`. Requires **column mapping** (`'delta.columnMapping.mode' = 'name'`) |
| Widen a type (int → bigint) | **Type widening** (`'delta.enableTypeWidening' = 'true'`) on recent runtimes; otherwise rewrite the table |
| Narrow / incompatible type change | Rewrite: `CREATE OR REPLACE TABLE … AS SELECT CAST(...)` (or `overwriteSchema`) |

> **Common mistake:** Turning on `mergeSchema` everywhere "so jobs stop failing". Then a typo in a source column name (`custmer_id`) silently creates a new column, and the real one fills with NULLs. Evolve schemas on purpose, ideally in reviewed code.

## File layout: why it matters

Each data file stores **min/max statistics** for its columns in the Delta log. When you filter `WHERE pickup_date = '2024-02-14'`, Delta skips every file whose min/max range can't contain that date. This is **data skipping**. It only works well if rows with similar values sit in the same files.

```viz
data-skipping
```

Two problems slow tables down:
1. **Small files.** Streaming and frequent appends create thousands of tiny files. Each file has overhead to open and list. **`OPTIMIZE`** compacts them into ~1 GB files.
2. **Poor clustering.** If every file contains every date, no file can be skipped. **Liquid clustering** reorganizes data so that rows with similar values of the clustering keys are stored together.

```sql
DESCRIBE DETAIL workspace.nyc_taxi.trips_raw;          -- note numFiles, sizeInBytes, clusteringColumns

ALTER TABLE workspace.nyc_taxi.trips_raw CLUSTER BY (tpep_pickup_datetime, PULocationID);
OPTIMIZE workspace.nyc_taxi.trips_raw;                  -- read the output metrics: files added/removed

DESCRIBE DETAIL workspace.nyc_taxi.trips_raw;          -- clusteringColumns is now set
```

> **Note:** Three months of taxi data is only a few hundred MB. It may already be just a handful of files, so `numFiles` may barely change, and that's expected. To see clustering pay off, run a selective query before and after, and compare **files read vs. files pruned** in the query profile:
>
> ```sql
> SELECT COUNT(*), AVG(fare_amount)
> FROM workspace.nyc_taxi.trips_raw
> WHERE tpep_pickup_datetime >= '2024-02-14' AND tpep_pickup_datetime < '2024-02-15';
> ```
>
> On a real company table with thousands of files, the difference is often 10–100×.

### Partitioning vs. liquid clustering

Before liquid clustering, tables were **partitioned**: `PARTITIONED BY (event_date)` creates one folder per value.

| | Hive-style partitioning | Liquid clustering |
|---|---|---|
| Layout | One folder per value | Files organized by key ranges, no folders |
| Change keys later | Rewrite the whole table | `ALTER TABLE … CLUSTER BY (…)`; new data uses it, `OPTIMIZE` reclusters incrementally |
| High-cardinality keys (customer_id) | Disaster: millions of tiny folders | Fine |
| Small tables (< ~1 TB) | Usually hurts: too many small files | Fine |
| Multiple keys | Nested folders multiply | Up to 4 keys |

Today's guidance:
- **Don't partition tables under about 1 TB.**
- Use **liquid clustering** on the columns you filter and join on most, or `CLUSTER BY AUTO` to let Databricks choose keys from your query history (managed tables).
- You'll still meet partitioned tables in older codebases, so know how they work.

> **Note:** On managed tables, **predictive optimization** may run `OPTIMIZE`, `VACUUM` and statistics collection automatically. That's great in production, but it means you won't always see "before" numbers when experimenting.

## Exercise

Your source system sends a **full daily snapshot** of zones. Write a MERGE that:
- updates changed rows, with null-safe change detection
- inserts new rows
- deletes zones that disappeared from the snapshot
- dedupes the snapshot first, in case it contains repeated IDs

Test it on `zones_scratch` with a snapshot that drops zone 264, changes zone 1 and adds zone 1000.

<details><summary>Solution</summary>

```sql
CREATE OR REPLACE TEMP VIEW snapshot AS
SELECT location_id, borough, zone, service_zone FROM workspace.nyc_taxi.zones_scratch
WHERE location_id NOT IN (1, 264)          -- drop the old zone 1 rows, so only the new version remains
UNION ALL SELECT 1, 'EWR', 'Newark Liberty', 'EWR'
UNION ALL SELECT 1000, 'Brooklyn', 'Test Zone', 'Boro Zone';

MERGE INTO workspace.nyc_taxi.zones_scratch AS t
USING (
  SELECT * FROM snapshot
  QUALIFY ROW_NUMBER() OVER (PARTITION BY location_id ORDER BY zone) = 1
) AS s
ON t.location_id = s.location_id
WHEN MATCHED AND NOT (t.zone <=> s.zone AND t.borough <=> s.borough AND t.service_zone <=> s.service_zone) THEN
  UPDATE SET zone = s.zone, borough = s.borough, service_zone = s.service_zone, updated_at = current_timestamp()
WHEN NOT MATCHED THEN
  INSERT (location_id, borough, zone, service_zone, updated_at) VALUES (s.location_id, s.borough, s.zone, s.service_zone, current_timestamp())
WHEN NOT MATCHED BY SOURCE THEN DELETE;
```

`zones_scratch` contains every ID twice (from the schema-evolution append), so the snapshot built from it has duplicates too. That's exactly why the `QUALIFY` dedupe is there: without it, MERGE fails with the multiple-match error. Duplicates on the **target** side don't cause an error: each matching target row is updated or deleted.
</details>

> **On the job:** Every "load table X incrementally" ticket ends in a MERGE. Write the dedupe CTE, the null-safe change condition and a comment explaining the match key **every time**. Reviewers check for exactly those three things.

```quiz
Q: An insert-only MERGE runs with a source batch containing the new key `id = 42` twice. What happens?
- [ ] MERGE fails with a multiple-match error
- [x] Both rows are inserted, creating a duplicate in the target
- [ ] Delta keeps only the latest row automatically
> The multiple-match error only fires when several source rows match the same target row for UPDATE/DELETE. New duplicates insert silently. Dedupe the source.

Q: `WHEN MATCHED AND t.city <> s.city THEN UPDATE …`: a customer's city changes from NULL to 'Austin'. Is it updated?
- [ ] Yes
- [x] No, `NULL <> 'Austin'` is NULL, not true
> Use `NOT (t.city <=> s.city)` or `t.city IS DISTINCT FROM s.city`.

Q: When is `WHEN NOT MATCHED BY SOURCE THEN DELETE` safe?
- [x] When the source is a complete snapshot of the entity
- [ ] When the source is an incremental batch of changes
- [ ] Always, it only deletes duplicates
> With an incremental batch, every target row that didn't change in this batch would be deleted.

Q: For a 300 GB table filtered mostly by `event_date` and `customer_id`, what's the recommended layout?
- [ ] PARTITIONED BY (customer_id)
- [ ] PARTITIONED BY (event_date, customer_id)
- [x] CLUSTER BY (event_date, customer_id) and run OPTIMIZE (or let predictive optimization do it)
> Liquid clustering handles high cardinality and multiple keys, and keys can change later. Don't partition tables under ~1 TB.

Q: What does OPTIMIZE do on a clustered Delta table? (choose all that apply)
- [x] Compacts small files into larger ones
- [x] Reorganizes data by the clustering keys
- [ ] Deletes old versions for time travel
- [ ] Changes the table's schema
> VACUUM removes old files; OPTIMIZE rewrites live data into better files.
```

## Checklist
- [ ] Load the zone lookup into a `zones` Delta table with explicit types
- [ ] Run the `MERGE` and confirm one update, one insert and one untouched row
- [ ] Explain the three MERGE traps (duplicates, NULLs, full-target scans) in your notes
- [ ] Add a column to a scratch table with `mergeSchema`, after seeing it fail without it
- [ ] Enable liquid clustering on `trips_raw`, run `OPTIMIZE`, and read its metrics
- [ ] Compare files read vs. pruned for a one-day query in the query profile
- [ ] Solve the full-snapshot MERGE exercise
