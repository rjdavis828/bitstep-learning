---
id: p1-delta-1
title: Delta Lake I: the transaction log, history, time travel and clones
week: 3
minutes: 120
type: lesson
workspace: Catalog=/explore/data
---
Delta Lake is the default table format on Databricks. Every table you create is Delta unless you say otherwise. Knowing how it works inside is what lets you answer "why did my query see half the data?" (it can't), "can we undo yesterday's bad load?" (yes, if…), and "why is storage growing?" (old versions).

## What a Delta table really is

A Delta table is **Parquet data files plus a `_delta_log/` folder**.
- Every write adds a numbered JSON **commit** to the log, listing the files it **added** and **removed**.
- Every 10 commits or so, a Parquet **checkpoint** summarizes the log so readers don't replay thousands of JSON files.
- A reader picks a version, reads the log up to that version, and gets the exact list of live files.

```text
trips_raw/
├── _delta_log/
│   ├── 00000000000000000000.json      ← version 0: add part-000.parquet, part-001.parquet
│   ├── 00000000000000000001.json      ← version 1: add part-002.parquet
│   ├── 00000000000000000002.json      ← version 2: remove part-000, add part-003 (an UPDATE)
│   └── 00000000000000000010.checkpoint.parquet
├── part-000.parquet   ← no longer in the latest version, still on disk
├── part-001.parquet
├── part-002.parquet
└── part-003.parquet
```

Run operations and time-travel to see this happen:

```viz
delta-log
```

What the log buys you:
- **Atomicity.** A write becomes visible only when its commit file is written, all at once. A job that dies halfway leaves orphan data files that no commit references, and readers never see them.
- **Isolation.** Readers read a fixed version (a snapshot). A writer committing mid-query doesn't change what the reader sees.
- **Concurrency control.** Writers use **optimistic concurrency**: each assumes no conflict, and if two writers touch the same files at the same time, the second commit fails with a `ConcurrentModificationException`-style error and must retry. Appends almost never conflict. Concurrent `UPDATE`/`MERGE` on the same data can.
- **Schema enforcement.** Writes with mismatched columns or types are rejected.
- **Time travel.** Older versions stay readable while their files exist.
- **Statistics.** The log stores per-file min/max/null counts for the first 32 columns, which enables **data skipping**.

## Create the raw table

Use the `conform()` loader from the Unity Catalog lesson. Paste the `TARGET` dictionary and the function into this notebook, then:

```python
from functools import reduce
from pyspark.sql import functions as F

raw_path = "/Volumes/workspace/nyc_taxi/raw"
files = sorted(f.path for f in dbutils.fs.ls(raw_path) if f.name.startswith("yellow_tripdata_"))
trips = reduce(lambda a, b: a.unionByName(b), [conform(f) for f in files])

(trips
 .withColumn("_ingested_at", F.current_timestamp())
 .write.mode("overwrite")
 .saveAsTable("workspace.nyc_taxi.trips_raw"))
```

```sql
DESCRIBE DETAIL workspace.nyc_taxi.trips_raw;    -- format = delta, numFiles, sizeInBytes, location
DESCRIBE HISTORY workspace.nyc_taxi.trips_raw;   -- version 0 = CREATE OR REPLACE TABLE AS SELECT
```

> **Common mistake:** Practising `UPDATE` and `DELETE` on your **raw** table. Raw data is your source of truth: Project 1 measures how many rows each cleaning rule removes, and that only works if `trips_raw` is untouched. Do destructive experiments on a **clone**.

## Clones: safe copies for experiments

```sql
-- DEEP CLONE copies the data files: a fully independent table
CREATE OR REPLACE TABLE workspace.nyc_taxi.trips_sandbox DEEP CLONE workspace.nyc_taxi.trips_raw;

-- SHALLOW CLONE copies only metadata and points at the source's files: instant, but depends on them
-- CREATE TABLE workspace.nyc_taxi.trips_peek SHALLOW CLONE workspace.nyc_taxi.trips_raw;
```

On the job:
- **Deep clones** are for backups and for copying prod data to dev.
- **Shallow clones** are for quick, throwaway test environments.

Both start their own history at version 0.

## Change the sandbox and read the history

```sql
DELETE FROM workspace.nyc_taxi.trips_sandbox WHERE fare_amount < 0;
UPDATE workspace.nyc_taxi.trips_sandbox SET passenger_count = NULL WHERE passenger_count = 0;

DESCRIBE HISTORY workspace.nyc_taxi.trips_sandbox;
```

Look at `operationMetrics` for the `DELETE` and `UPDATE`:
- You'll probably see `numDeletionVectorsAdded` instead of lots of rewritten files. **Deletion vectors** are on by default for new tables. Rather than rewriting a whole Parquet file to delete 3 rows, Delta writes a small bitmap that marks those rows as deleted. Readers skip the marked rows.
- Later, `OPTIMIZE` (or predictive optimization) rewrites the files and purges deleted rows for good.

This makes deletes and updates much faster. The trade-off is slightly slower reads until the files are compacted.

## Time travel

```sql
SELECT COUNT(*) FROM workspace.nyc_taxi.trips_sandbox VERSION AS OF 0;
SELECT COUNT(*) FROM workspace.nyc_taxi.trips_sandbox;

-- by time (use a timestamp from DESCRIBE HISTORY):
-- SELECT * FROM workspace.nyc_taxi.trips_sandbox TIMESTAMP AS OF '2026-03-01T10:00:00';

-- what changed between two versions? rows in v0 that are gone now:
SELECT COUNT(*) FROM (
  SELECT * FROM workspace.nyc_taxi.trips_sandbox VERSION AS OF 0
  EXCEPT ALL
  SELECT * FROM workspace.nyc_taxi.trips_sandbox
);

RESTORE TABLE workspace.nyc_taxi.trips_sandbox TO VERSION AS OF 0;
SELECT COUNT(*) FROM workspace.nyc_taxi.trips_sandbox;   -- back to the original count
DESCRIBE HISTORY workspace.nyc_taxi.trips_sandbox;        -- RESTORE is itself a new version
```

In Python: `spark.read.option("versionAsOf", 0).table("workspace.nyc_taxi.trips_sandbox")`.

### How long can you go back?

Two settings decide it:

| Table property | Default | Controls |
|---|---|---|
| `delta.logRetentionDuration` | 30 days | How long **commit history** is kept |
| `delta.deletedFileRetentionDuration` | 7 days | How old removed **data files** must be before `VACUUM` may delete them |

**`VACUUM`** physically deletes data files that no version within the retention window needs. After a vacuum, versions whose files are gone **can't be read**. That's why time travel isn't a backup strategy:
- It's limited to the retention window.
- It's gone if the table is dropped and the 7-day `UNDROP` window has passed.
- It doesn't protect against a bad change you notice after a month.

```sql
VACUUM workspace.nyc_taxi.trips_sandbox DRY RUN;   -- lists files that WOULD be deleted, deletes nothing
```

The dry run probably lists nothing, because the removed files are younger than 7 days. That's the safety margin working.

> **Note:** On managed tables, **predictive optimization** runs `VACUUM` and `OPTIMIZE` automatically when it decides they're worthwhile. Retention below 7 days is blocked by a safety check, because a running query or stream might still need those files.

## Schema enforcement in action

```python
from pyspark.sql import functions as F

bad = spark.table("workspace.nyc_taxi.trips_sandbox").limit(5).withColumn("fare_amount", F.lit("free"))
try:
    bad.write.mode("append").saveAsTable("workspace.nyc_taxi.trips_sandbox")
except Exception as e:
    print(type(e).__name__, str(e)[:300])
```

The append fails because `fare_amount` is a string instead of a decimal. Plain Parquet folders accept anything, and the next reader breaks. Delta rejects it at write time.

## Interview question: "Why Delta, not plain Parquet?"

Write your answer in the notes box before reading this one.

> **Interview:** A strong answer:
> - ACID transactions: no partial writes, and readers get consistent snapshots
> - `MERGE`, `UPDATE` and `DELETE`, which make upserts, CDC and GDPR deletes practical
> - schema enforcement and controlled evolution
> - time travel for audits, debugging and fast rollbacks
> - file statistics, clustering and deletion vectors for performance
> - one table serving batch and streaming reads and writes
> - and it's still open Parquet underneath, so there's no lock-in

> **On the job:** A bad load went out last night and dashboards are wrong. The playbook is:
> 1. `DESCRIBE HISTORY` to find the bad version and what wrote it
> 2. `RESTORE TABLE … TO VERSION AS OF <last good>` to stop the bleeding in seconds
> 3. fix the job
> 4. re-run it
>
> Being calm and fast with these three commands in your first incident earns a lot of trust.

```quiz
Q: A job crashes halfway through writing 200 files to a Delta table. What do readers see?
- [ ] The 100 files written so far
- [x] The previous version: uncommitted files aren't referenced by the log
- [ ] An error until someone repairs the table
> A write only becomes visible when its commit lands in `_delta_log`. Orphaned files are invisible and later vacuumed.

Q: You ran VACUUM with the default retention yesterday. Can you time-travel to a version from 30 days ago?
- [ ] Yes, the log keeps 30 days of history
- [x] Probably not: data files only needed by versions older than 7 days may have been deleted
- [ ] Yes, VACUUM only removes log files
> The log may remember the version, but VACUUM deleted the data files it needs.

Q: Your team wants to test a risky MERGE on production-sized data without touching production. Best option?
- [ ] Run it on production inside a transaction
- [x] CLONE the table (deep or shallow) and run it on the clone
- [ ] Export to CSV and test locally
> Clones give you an independent table with the same data in seconds (shallow) or minutes (deep).

Q: After a DELETE, `operationMetrics` shows `numDeletionVectorsAdded = 3` and few files rewritten. Why?
- [x] Deletion vectors mark deleted rows instead of rewriting whole files
- [ ] The DELETE failed
- [ ] VACUUM ran automatically
> Deletion vectors make DML cheaper. OPTIMIZE later rewrites files to purge the marked rows.

Q: Which are true of time travel? (choose all that apply)
- [x] It's useful for audits, debugging and quick rollbacks
- [ ] It replaces backups
- [x] It's limited by retention settings and VACUUM
- [x] RESTORE creates a new version rather than deleting history
> Time travel is an operational safety net, not a backup strategy.
```

## Checklist
- [ ] Write your raw trips to a managed Delta table with the `conform()` loader
- [ ] Read `DESCRIBE DETAIL` and `DESCRIBE HISTORY` for it
- [ ] Deep-clone it to `trips_sandbox`
- [ ] Run a `DELETE` and an `UPDATE` on the sandbox, and find the deletion-vector metrics
- [ ] Query an older version with `VERSION AS OF` and diff two versions with `EXCEPT ALL`
- [ ] `RESTORE` the sandbox to version 0 and confirm the row count
- [ ] Run `VACUUM … DRY RUN` and explain the result
- [ ] Watch a schema-mismatched append fail
- [ ] Write down four things Delta gives you that plain Parquet doesn't
