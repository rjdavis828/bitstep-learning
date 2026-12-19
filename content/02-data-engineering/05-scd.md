---
id: p2-scd
title: Slowly changing dimensions and CDC: SCD Type 1 and Type 2
week: 6
minutes: 150
type: lesson
workspace: SQL editor=/sql/editor; Jobs & Pipelines=/jobs
---
Dimensions like customers, products and employees **change over time**. How you store those changes decides which questions you can answer later. "What was this customer's tier when they placed that order?" is impossible to answer if you overwrote the tier. This is one of the most-asked data-modeling topics in interviews, and you'll build both kinds here: once by hand, once in the flagship pipeline.

## The types

| Type | On change | History? | Use when |
|---|---|---|---|
| **Type 0** | Never change (keep the original) | Original only | Birth date, original signup channel |
| **Type 1** | Overwrite in place | No | Typo fixes, attributes where only "now" matters |
| **Type 2** | Close the old row, insert a new version | **Full** | Attributes that affect how you analyse past facts: tier, region, price, manager |
| **Type 3** | Keep "current" and "previous" columns | One step | Rare: "compare to the previous territory" |

Toggle between Type 1 and Type 2, apply changes, and query "as of" a date:

```viz
scd2
```

A Type 2 row carries its **validity interval**:

| customer_sk | customer_id | city | tier | valid_from | valid_to | is_current |
|---|---|---|---|---|---|---|
| 101 | 1 | Austin | silver | 2026-01-10 | 2026-02-01 | false |
| 245 | 1 | Dallas | silver | 2026-02-01 | 2026-03-10 | false |
| 377 | 1 | Dallas | gold | 2026-03-10 | NULL | true |

- **`customer_id`** is the business key, repeated once per version.
- **`customer_sk`** is a surrogate key, unique per version. Facts point to it.
- The interval is **half-open**: `valid_from <= t < valid_to`, so each moment matches exactly one version.

## CDC: where changes come from

**Change data capture (CDC)** means getting the stream of inserts, updates and deletes from a source system, typically a database's transaction log, via tools like Debezium, Fivetran or Lakeflow Connect, or via Delta's change data feed. A CDC record usually looks like:

```json
{"customer_id": 1, "name": "Ana Ruiz", "city": "Dallas", "tier": "silver",
 "operation": "UPDATE", "updated_at": "2026-02-01T00:00:00"}
```

Three hard parts of applying CDC correctly:
1. **Ordering.** Records can arrive out of order. You need a **sequence** column (a timestamp, a log sequence number) and must apply the latest per key.
2. **Duplicates.** The same change can be delivered twice.
3. **Deletes.** A DELETE must close the current version (SCD2) or remove the row (SCD1), and a late-arriving older UPDATE mustn't resurrect it.

## SCD Type 2 by hand with MERGE

Build it once by hand, because interviewers ask for exactly this. It goes in a scratch schema so it doesn't collide with the flagship:

```sql
CREATE SCHEMA IF NOT EXISTS workspace.learn;

CREATE OR REPLACE TABLE workspace.learn.dim_customer (
  customer_sk BIGINT GENERATED ALWAYS AS IDENTITY,
  customer_id INT,
  name        STRING,
  city        STRING,
  tier        STRING,
  valid_from  TIMESTAMP,
  valid_to    TIMESTAMP,
  is_current  BOOLEAN
);

CREATE OR REPLACE TEMP VIEW customer_updates AS
SELECT * FROM VALUES
  (1, 'Ana Ruiz',   'Austin', 'silver', TIMESTAMP '2026-01-10'),
  (2, 'Ben Okafor', 'Denver', 'silver', TIMESTAMP '2026-01-10')
AS t(customer_id, name, city, tier, updated_at);
```

Now the MERGE. It's built around a trick: each **changed** customer appears **twice** in the source.

```sql
MERGE INTO workspace.learn.dim_customer AS t
USING (
  WITH latest AS (                       -- 0) one row per customer in this batch: the newest change
    SELECT * FROM customer_updates
    QUALIFY ROW_NUMBER() OVER (PARTITION BY customer_id ORDER BY updated_at DESC) = 1
  )
  -- 1) keyed on customer_id: matches the current row (to expire it), or inserts brand-new customers
  SELECT customer_id AS merge_key, * FROM latest
  UNION ALL
  -- 2) changed customers again with a NULL key: never matches, so it INSERTS the new version
  SELECT NULL AS merge_key, u.*
  FROM latest u
  JOIN workspace.learn.dim_customer c
    ON c.customer_id = u.customer_id AND c.is_current
  WHERE NOT (c.name <=> u.name AND c.city <=> u.city AND c.tier <=> u.tier)
) AS s
ON t.customer_id = s.merge_key AND t.is_current
WHEN MATCHED AND NOT (t.name <=> s.name AND t.city <=> s.city AND t.tier <=> s.tier) THEN
  UPDATE SET is_current = false, valid_to = s.updated_at
WHEN NOT MATCHED THEN
  INSERT (customer_id, name, city, tier, valid_from, valid_to, is_current)
  VALUES (s.customer_id, s.name, s.city, s.tier, s.updated_at, NULL, true);
```

1. Run it once: 2 inserts.
2. Re-run it **without changing anything**: 0 rows affected. It's idempotent, because unchanged rows match nothing.
3. Change the view so Ana is in `'Dallas'` with `TIMESTAMP '2026-02-01'`, and run both statements again. Ana now has two rows: Austin closed at Feb 1, Dallas current.

```sql
SELECT * FROM workspace.learn.dim_customer ORDER BY customer_id, valid_from;
```

Why the `<=>` comparisons? A change from `NULL` to a value must count as a change. With `<>`, it would evaluate to `NULL` and be skipped. (Phase 1 covered this trap.)

Limitations of this hand-written version, which you should be able to name in an interview:
- It assumes each batch is **newer** than what's in the table. A late-arriving older change would be applied as if it were current.
- It applies only the **latest** change per key per batch. Intermediate versions within a batch are lost, unless you process the changes in order.
- It doesn't handle **deletes**.

Production CDC engines handle all three, which is why the pipeline approach below is preferred.

## Point-in-time joins: using the history

The whole point of SCD2 is answering questions **as of the time of the fact**:

```sql
-- what was each order's customer tier WHEN the order was placed?
SELECT o.order_id, o.order_ts, d.customer_sk, d.tier AS tier_at_order_time
FROM workspace.silver.orders o
LEFT JOIN workspace.learn.dim_customer d
  ON  d.customer_id = o.customer_id
  AND o.order_ts >= d.valid_from
  AND (d.valid_to IS NULL OR o.order_ts < d.valid_to);
```

Use a **LEFT** join. An inner join would silently drop facts whose customer has no matching version, like a late-arriving dimension or a bad key, so your revenue would shrink without any error. Count unmatched rows instead, as a data-quality check.

## In the flagship: AUTO CDC into SCD Type 2

Your generator already writes a customer change feed to `landing/customers/` (an initial load, then updates and deletes). Add a second file to your pipeline's source folder, **`02_customers.sql`**:

```sql
-- BRONZE: raw customer change records
CREATE OR REFRESH STREAMING TABLE workspace.bronze.customers_cdc
COMMENT 'Customer CDC records as landed (INSERT/UPDATE/DELETE). Append-only.'
TBLPROPERTIES ('pipelines.reset.allowed' = 'false')
AS SELECT *, _metadata.file_path AS _source_file, current_timestamp() AS _ingested_at
FROM STREAM read_files('/Volumes/workspace/bronze/landing/customers', format => 'json',
                       schemaHints => 'customer_id BIGINT');

-- typed view of the feed (not persisted)
CREATE TEMPORARY VIEW customers_cdc_typed AS
SELECT customer_id, name, email, city, tier, upper(operation) AS operation,
       CAST(updated_at AS TIMESTAMP) AS updated_at
FROM STREAM(workspace.bronze.customers_cdc)
WHERE customer_id IS NOT NULL;

-- SILVER: full history, SCD Type 2
CREATE OR REFRESH STREAMING TABLE workspace.silver.customers_history
COMMENT 'Customer history (SCD Type 2). One row per customer version; __START_AT/__END_AT give validity.';

CREATE FLOW customers_scd2 AS AUTO CDC INTO workspace.silver.customers_history
FROM STREAM(customers_cdc_typed)
KEYS (customer_id)
APPLY AS DELETE WHEN operation = 'DELETE'
SEQUENCE BY updated_at
COLUMNS * EXCEPT (operation)
STORED AS SCD TYPE 2
TRACK HISTORY ON city, tier;      -- only these columns create new versions; name/email changes overwrite in place
```

Run the pipeline, then explore:

```sql
-- customers with more than one version
SELECT customer_id, city, tier, __START_AT, __END_AT
FROM workspace.silver.customers_history
WHERE customer_id IN (SELECT customer_id FROM workspace.silver.customers_history GROUP BY 1 HAVING COUNT(*) > 1)
ORDER BY customer_id, __START_AT;

-- current customers (closed accounts have a non-null __END_AT on their last version)
SELECT COUNT(*) AS current_customers FROM workspace.silver.customers_history WHERE __END_AT IS NULL;
```

How AUTO CDC SCD2 works:
- **`__START_AT` / `__END_AT`** are the validity interval, taken from the `SEQUENCE BY` column. The current version has `__END_AT = NULL`.
- **Out-of-order records** are placed correctly in the history, and intermediate versions are preserved.
- **`APPLY AS DELETE WHEN`** closes the current version: its `__END_AT` is set, and no new version opens. A late-arriving older UPDATE won't resurrect a deleted key.
- **`TRACK HISTORY ON`** limits which columns create new versions. Without it, every column does. Tracking only analytically meaningful columns keeps the table smaller and avoids versions created by trivial edits.
- The older syntax is **`APPLY CHANGES INTO`**, and in Python `dlt.apply_changes(...)`. You'll still see both.

To check that deletes worked, find a customer whose **last** change was a DELETE and confirm their latest version is closed:

```sql
WITH last_op AS (
  SELECT customer_id, operation FROM workspace.bronze.customers_cdc
  QUALIFY ROW_NUMBER() OVER (PARTITION BY customer_id ORDER BY updated_at DESC) = 1
)
SELECT h.customer_id, h.city, h.__START_AT, h.__END_AT
FROM last_op l JOIN workspace.silver.customers_history h USING (customer_id)
WHERE l.operation = 'DELETE'
ORDER BY h.customer_id, h.__START_AT;
```

Every row returned should have a non-null `__END_AT`. If you see none, run the generator for a few more batches. Deletes are rare (about one per batch).

> **On the job:** The typical sources are:
> - Debezium or Kafka CDC from Postgres/MySQL
> - Fivetran/Lakeflow Connect replicas with `_fivetran_deleted` flags
> - Delta change data feed from upstream tables
>
> The shape is always the same: **key, sequence, operation, columns**. Identify those four in any new source and you know how to apply it.

> **Common mistake:** Joining facts to an SCD2 dimension on the business key alone (`ON o.customer_id = d.customer_id`). Every order then matches **every version** of its customer: fan-out, and doubled or tripled revenue. Join on the surrogate key, or on the business key **plus** the validity interval.

```quiz
Q: Marketing wants revenue by the customer's tier **at the time of each order**. Which design supports this?
- [ ] SCD Type 1 on tier
- [x] SCD Type 2 on tier, plus a point-in-time join
- [ ] Storing only the latest tier on the fact table later
> Type 1 overwrites history. Type 2 keeps every version with validity dates.

Q: A fact table is joined to an SCD2 dimension with `ON f.customer_id = d.customer_id` only. What goes wrong?
- [ ] Nothing, it's the standard join
- [x] Each fact matches every historical version of the customer, multiplying rows
- [ ] Deleted customers are hidden
> Join on the surrogate key or add the validity interval to the condition.

Q: An UPDATE for customer 7 sequenced at 10:00 arrives after a DELETE sequenced at 11:00. With AUTO CDC sequencing on that timestamp, what's the outcome?
- [ ] The UPDATE resurrects the customer
- [x] The customer stays deleted, and the 10:00 version is placed correctly in history
- [ ] The pipeline fails
> Sequencing makes the result independent of arrival order.

Q: What does `TRACK HISTORY ON city, tier` do?
- [x] Only changes to city or tier create new versions; other columns are updated in place
- [ ] Only city and tier are stored
- [ ] It enables time travel on those columns
> It controls which columns are SCD2 versus SCD1 within the same table.

Q: Why is a LEFT join recommended for point-in-time lookups?
- [ ] It's faster
- [x] An inner join would silently drop facts without a matching dimension version
- [ ] SCD2 tables require it
> Missing matches should be visible and counted, not silently removed.
```

## Checklist
- [ ] Build `learn.dim_customer` and run the hand-written SCD2 `MERGE` (2 inserts)
- [ ] Re-run with no changes and confirm 0 rows are affected
- [ ] Change one customer's city, rerun, and confirm a history row exists
- [ ] Run a point-in-time LEFT JOIN with `valid_from` / `valid_to`
- [ ] Add `02_customers.sql` with AUTO CDC SCD Type 2 to the flagship pipeline and run it
- [ ] Find a customer with several versions, and check that a deleted customer's last version is closed
- [ ] Explain SCD1 vs. SCD2 out loud in under a minute
