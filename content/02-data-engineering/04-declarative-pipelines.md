---
id: p2-pipelines
title: Lakeflow Declarative Pipelines: the flagship's bronze and silver layers
week: 6
minutes: 180
type: lesson
workspace: Jobs & Pipelines=/jobs; Catalog=/explore/data
---
In the last two lessons you managed checkpoints, schema locations, triggers, in-batch dedupe and MERGE conditions by hand. **Lakeflow Declarative Pipelines** (formerly Delta Live Tables, DLT) let you **declare the tables you want**. The framework:

- works out the dependency graph and runs tables in the right order
- manages checkpoints and schema evolution
- retries transient failures
- records data-quality metrics and lineage

This lesson builds the **real flagship pipeline**: bronze, validated silver, quarantine, and a deduplicated current-state orders table.

## The building blocks

| Object | Processes | Use for |
|---|---|---|
| **Streaming table** | Each input row **once**, incrementally (append-style) | Ingestion from files/Kafka, row-by-row transforms, CDC targets |
| **Materialized view** | A query whose result is kept up to date; **incrementally refreshed** when possible, else recomputed | Joins, aggregates, dimensions, anything that must reflect updates and deletes upstream |
| **Temporary view** | Not persisted; just a named step inside the pipeline | Intermediate logic you don't want as a table |
| **Expectation** | A data-quality rule on a table or view | Warn, drop or fail on bad rows, with metrics |
| **Flow** | Writes into a target, e.g. **AUTO CDC** flows | Upserts, SCDs, combining several sources into one table |

> **Tip:** The most common design question: **streaming table or materialized view?** If the input is append-only and you transform row by row, use a streaming table. If the result depends on **aggregations, joins with changing tables, or updates/deletes** upstream, use a materialized view. A streaming table never revisits rows it already processed.

## Create the pipeline

1. Go to [Jobs & Pipelines](ws:/jobs), then choose **Create → ETL pipeline**.
2. Name it **`orders_pipeline`**. Set the default catalog to `workspace` and the default schema to `silver`. Compute is serverless.
3. Point its source code to a folder inside your Git folder, e.g. `02-lakehouse-pipeline/src/pipeline/`. Create a file **`01_orders.sql`** there.

Your pipeline writes to three schemas, so tables below use **fully qualified names** (`workspace.bronze.…`). Pipelines publish to any catalog/schema you have privileges on. Very old pipelines used a single "LIVE" schema, and you'll still see `LIVE.` prefixes in old examples.

## The pipeline code

Paste this into `01_orders.sql`:

```sql
-- =====================================================================
-- BRONZE: incremental ingest of raw order files (Auto Loader underneath)
-- =====================================================================
CREATE OR REFRESH STREAMING TABLE workspace.bronze.orders_raw
COMMENT 'Orders exactly as landed (JSON lines) plus ingestion metadata. Append-only. Grain: one row per record received.'
TBLPROPERTIES ('pipelines.reset.allowed' = 'false')       -- a full refresh must never wipe bronze
AS SELECT *,
          _metadata.file_path AS _source_file,
          current_timestamp()  AS _ingested_at
FROM STREAM read_files(
  '/Volumes/workspace/bronze/landing/orders',
  format => 'json',
  schemaHints => 'customer_id BIGINT, product_id BIGINT, quantity BIGINT, unit_price DECIMAL(10,2)'
);

-- =====================================================================
-- SILVER: validated, typed order events (one row per status change)
-- =====================================================================
CREATE OR REFRESH STREAMING TABLE workspace.silver.orders_valid (
  CONSTRAINT has_order_id EXPECT (order_id IS NOT NULL)    ON VIOLATION DROP ROW,
  CONSTRAINT has_customer EXPECT (customer_id IS NOT NULL) ON VIOLATION DROP ROW,
  CONSTRAINT positive_qty EXPECT (quantity > 0)            ON VIOLATION DROP ROW,
  CONSTRAINT valid_times  EXPECT (order_ts IS NOT NULL AND updated_ts IS NOT NULL) ON VIOLATION DROP ROW,
  CONSTRAINT known_status EXPECT (status IN ('placed', 'shipped', 'delivered', 'returned', 'cancelled'))
)
COMMENT 'Validated order events. Grain: one row per order status change. Failures go to orders_quarantine.'
AS SELECT order_id,
          customer_id,
          product_id,
          quantity,
          unit_price,
          CAST(quantity * unit_price AS DECIMAL(12,2)) AS amount,
          lower(status)                       AS status,
          try_cast(order_ts AS TIMESTAMP)     AS order_ts,
          try_cast(updated_ts AS TIMESTAMP)   AS updated_ts,
          _source_file,
          _ingested_at
FROM STREAM(workspace.bronze.orders_raw);

-- The inverse of the DROP rules: keep every rejected row, with a reason
CREATE OR REFRESH STREAMING TABLE workspace.silver.orders_quarantine
COMMENT 'Order records that failed validation, with the reason. Grain: one row per rejected record.'
AS SELECT *,
  CASE WHEN order_id IS NULL                                THEN 'missing order_id'
       WHEN customer_id IS NULL                             THEN 'missing customer_id'
       WHEN quantity IS NULL OR quantity <= 0               THEN 'non-positive quantity'
       ELSE 'unparseable timestamp' END AS _dq_reason
FROM STREAM(workspace.bronze.orders_raw)
WHERE order_id IS NULL OR customer_id IS NULL OR quantity IS NULL OR quantity <= 0
   OR try_cast(order_ts AS TIMESTAMP) IS NULL OR try_cast(updated_ts AS TIMESTAMP) IS NULL;

-- =====================================================================
-- SILVER: current state, one row per order (dedupes re-sends, applies status updates)
-- =====================================================================
CREATE OR REFRESH STREAMING TABLE workspace.silver.orders
COMMENT 'One row per order with its latest status (SCD Type 1). Grain: order_id.';

CREATE FLOW orders_latest AS AUTO CDC INTO workspace.silver.orders
FROM STREAM(workspace.silver.orders_valid)
KEYS (order_id)
SEQUENCE BY STRUCT(updated_ts, _source_file)     -- latest update wins; the file name breaks exact ties
COLUMNS * EXCEPT (_source_file, _ingested_at)
STORED AS SCD TYPE 1;

-- =====================================================================
-- SILVER: product catalogue (small reference file, recomputed each update)
-- =====================================================================
CREATE OR REFRESH MATERIALIZED VIEW workspace.silver.products
COMMENT 'Product catalogue. Grain: product_id.'
AS SELECT CAST(product_id AS BIGINT)      AS product_id,
          name,
          category,
          CAST(list_price AS DECIMAL(10,2)) AS list_price
FROM read_files('/Volumes/workspace/bronze/landing/products/', format => 'csv', header => true);
```

What each part does:
- **`STREAM read_files(...)`** is Auto Loader in SQL. The pipeline manages its checkpoint and schema location for you.
- **`pipelines.reset.allowed = false`** protects bronze. A **full refresh** normally truncates streaming tables and reprocesses from the source. If old landing files have been cleaned up, that would lose data forever. With this property, a full refresh leaves bronze alone.
- **Expectations** with `ON VIOLATION DROP ROW` remove bad rows and **count** them. `known_status` has no action, so it only records violations (warn). There's also `ON VIOLATION FAIL UPDATE`, which stops the whole update.
- **The quarantine table** is the exact inverse of the drop rules. Expectations count dropped rows but don't keep them. The quarantine keeps them, with a reason, so someone can investigate and reprocess.
- **`AUTO CDC … STORED AS SCD TYPE 1`** keeps one row per `order_id`. For each key it applies the record with the highest `SEQUENCE BY` value. That handles three things at once: **re-sent duplicates** (same sequence, same values), **status updates** (later `updated_ts` wins), and **out-of-order arrival** (an older event arriving late can't overwrite a newer one). It's the `foreachBatch` + MERGE you hand-wrote in the last lesson, managed for you.

## Run, then explore

1. Click **Run pipeline** (or **Start**). Watch the graph build `orders_raw → orders_valid / orders_quarantine → orders`, plus `products`.
2. Click `orders_valid` and open the **Data quality** tab: how many rows did each expectation drop?
3. Compare that with the quarantine:

```sql
SELECT _dq_reason, COUNT(*) FROM workspace.silver.orders_quarantine GROUP BY ALL;

-- one row per order? (must return nothing)
SELECT order_id, COUNT(*) FROM workspace.silver.orders GROUP BY order_id HAVING COUNT(*) > 1;

-- events vs. current state
SELECT (SELECT COUNT(*) FROM workspace.silver.orders_valid) AS events,
       (SELECT COUNT(*) FROM workspace.silver.orders)       AS orders,
       (SELECT COUNT(*) FROM workspace.bronze.orders_raw)   AS raw_records;
```

4. Run the generator for one more batch, then run the pipeline again. In the update details, note that only the **new** files were read.

## Updates, refreshes and modes

| Action | What happens |
|---|---|
| **Update** (normal run) | Streaming tables process new input; materialized views refresh, incrementally when possible |
| **Full refresh** (all or selected tables) | Streaming tables are truncated and reprocessed from the source; checkpoints reset. **Dangerous for bronze** unless `pipelines.reset.allowed = false` |
| **Refresh selected tables** | Only the tables you pick, which is useful when iterating on one table |
| **Development mode** | Reuses compute between runs and doesn't retry, for fast iteration |
| **Production mode** | Retries on failure, releases compute after each update. What scheduled runs use |

**Parameters** keep paths and names out of the code. In the pipeline settings, add a configuration key like `landing_root = /Volumes/workspace/bronze/landing`, then reference it as `'${landing_root}/orders'` in SQL, or `spark.conf.get("landing_root")` in Python. Phase 3 uses this to deploy the same pipeline to dev and prod.

## Monitoring with the event log

Every pipeline writes a structured **event log** you can query with SQL. It's how you build alerts and data-quality dashboards:

```sql
-- data-quality results per expectation, per update
SELECT timestamp,
       details:flow_progress.data_quality.expectations AS expectations
FROM event_log(TABLE(workspace.silver.orders_valid))
WHERE event_type = 'flow_progress'
  AND details:flow_progress.data_quality IS NOT NULL
ORDER BY timestamp DESC;

-- rows processed per flow per update
SELECT timestamp, origin.flow_name, details:flow_progress.metrics.num_output_rows AS rows_out
FROM event_log(TABLE(workspace.silver.orders_valid))
WHERE event_type = 'flow_progress' AND details:flow_progress.metrics IS NOT NULL
ORDER BY timestamp DESC;
```

## The same thing in Python

Pipelines can mix SQL and Python files. Here's the silver logic in Python. The module is `pyspark.pipelines`, and older code uses `import dlt` with the same decorators:

```python
from pyspark import pipelines as dp
from pyspark.sql import functions as F

@dp.table(name="workspace.silver.orders_valid", comment="Validated order events")
@dp.expect_or_drop("has_customer", "customer_id IS NOT NULL")
@dp.expect_or_drop("positive_qty", "quantity > 0")
@dp.expect("known_status", "status IN ('placed','shipped','delivered','returned','cancelled')")
def orders_valid():
    return (spark.readStream.table("workspace.bronze.orders_raw")
            .withColumn("amount", (F.col("quantity") * F.col("unit_price")).cast("decimal(12,2)"))
            .withColumn("order_ts", F.expr("try_cast(order_ts AS TIMESTAMP)"))
            .withColumn("updated_ts", F.expr("try_cast(updated_ts AS TIMESTAMP)")))

dp.create_streaming_table("workspace.silver.orders")
dp.create_auto_cdc_flow(
    target="workspace.silver.orders",
    source="workspace.silver.orders_valid",
    keys=["order_id"],
    sequence_by=F.struct("updated_ts", "_source_file"),
    except_column_list=["_source_file", "_ingested_at"],
    stored_as_scd_type=1,
)
```

Don't add this file to your pipeline as well, or both versions would define the same tables. Python is useful when you generate many similar tables in a loop, or need Python libraries.

> **Common mistake:** Using a **streaming table** for an aggregate like daily revenue. Streaming tables process each row once, so when an order is later **cancelled**, yesterday's revenue never gets corrected. Aggregates over changing data belong in **materialized views**. You'll build those in the gold lesson.

> **On the job:** Many teams standardize on declarative pipelines for ingestion and transformation because of the built-in data-quality metrics, lineage and retries. Others use hand-written jobs or dbt. Either way, the concepts are identical:
> - incremental ingest
> - validate and quarantine
> - dedupe and upsert by key with a sequence column
> - recompute aggregates that depend on changing data

```quiz
Q: Daily revenue must reflect orders that get cancelled days later. Which object should compute it?
- [ ] A streaming table, because it's incremental
- [x] A materialized view, so results are refreshed when upstream rows change
- [ ] A temporary view
> Streaming tables never revisit already-processed rows. Materialized views recompute (incrementally when possible) to reflect updates.

Q: What does `ON VIOLATION DROP ROW` do with the bad rows?
- [ ] Moves them to a quarantine table automatically
- [x] Drops them from the target and records how many were dropped in the metrics
- [ ] Fails the update
> Expectations count but don't keep dropped rows. Build a quarantine table with the inverse condition to keep them.

Q: Why set `pipelines.reset.allowed = false` on a bronze streaming table?
- [x] A full refresh would truncate it and re-read the source, losing data if old files are gone
- [ ] To make it faster
- [ ] It's required for expectations
> Bronze may hold data the source no longer has. Protect it from accidental full refreshes.

Q: An order's "shipped" event arrives after its "delivered" event. With AUTO CDC sequenced by updated_ts, what's the final status?
- [ ] shipped, because it arrived last
- [x] delivered, because it has the later updated_ts
- [ ] Both rows are kept
> AUTO CDC applies the highest sequence value per key, regardless of arrival order.

Q: What's in a pipeline's event log? (choose all that apply)
- [x] Expectation pass/fail counts per update
- [x] Rows processed per flow
- [x] Errors and retries
- [ ] The table data itself
> The event log is operational metadata, and you can query it with SQL for monitoring.
```

## Checklist
- [ ] Create the serverless `orders_pipeline` with default catalog `workspace` and schema `silver`
- [ ] Add `01_orders.sql` (bronze, validated silver, quarantine, `silver.orders`, products) and run it
- [ ] Compare the Data quality tab's drop counts with `orders_quarantine` by reason
- [ ] Prove `silver.orders` has exactly one row per `order_id`
- [ ] Generate a new batch, run an update, and confirm only new files were processed
- [ ] Query the event log for expectation results
- [ ] Change one expectation to `ON VIOLATION FAIL UPDATE`, run it, read the error, then change it back
