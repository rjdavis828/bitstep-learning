---
id: p1-delta-design
title: Delta table design: constraints, identity keys, change data feed and documentation
week: 3
minutes: 90
type: lesson
workspace: Catalog=/explore/data
---
Creating a table is easy. Creating one that **protects itself** from bad data, has stable keys, tells downstream jobs what changed, and documents itself for the next engineer is what makes tables production-grade. This lesson is a tour of the features senior engineers reach for when they write `CREATE TABLE`.

## A production-grade table definition

```sql
CREATE SCHEMA IF NOT EXISTS workspace.learn;

CREATE OR REPLACE TABLE workspace.learn.orders (
  order_sk      BIGINT GENERATED ALWAYS AS IDENTITY            COMMENT 'Surrogate key, assigned by Delta',
  order_id      STRING        NOT NULL                          COMMENT 'Business key from the source system',
  customer_id   STRING        NOT NULL,
  order_ts      TIMESTAMP     NOT NULL                          COMMENT 'UTC',
  order_date    DATE          GENERATED ALWAYS AS (CAST(order_ts AS DATE)) COMMENT 'Derived from order_ts',
  amount        DECIMAL(12,2) NOT NULL,
  status        STRING        DEFAULT 'pending',
  _loaded_at    TIMESTAMP     DEFAULT current_timestamp(),
  CONSTRAINT orders_pk PRIMARY KEY (order_id) NOT ENFORCED
)
CLUSTER BY (order_date, customer_id)
COMMENT 'One row per customer order. Grain: order_id. Source: shop DB via daily extract. Owner: data-eng.'
TBLPROPERTIES (
  'delta.enableChangeDataFeed' = 'true',
  'delta.feature.allowColumnDefaults' = 'supported'
);

ALTER TABLE workspace.learn.orders ADD CONSTRAINT positive_amount CHECK (amount > 0);
ALTER TABLE workspace.learn.orders ADD CONSTRAINT valid_status CHECK (status IN ('pending', 'shipped', 'cancelled', 'returned'));
```

Each piece, and why it's there:

| Feature | What it does | Enforced? |
|---|---|---|
| `NOT NULL` | Rejects writes with nulls in the column | **Yes**: the whole write fails |
| `CHECK` constraint | Rejects writes where the expression is false | **Yes**: the whole write fails |
| `PRIMARY KEY` / `FOREIGN KEY` | Documents keys for BI tools, the optimizer and humans | **No** (informational) |
| `GENERATED ALWAYS AS IDENTITY` | Delta assigns unique, increasing (not necessarily consecutive) IDs | Yes, you can't insert your own values |
| `GENERATED ALWAYS AS (expr)` | Column computed from other columns on write | Yes |
| `DEFAULT` | Value used when an insert omits the column | n/a |
| `COMMENT` on table and columns | Documentation shown in Catalog Explorer, used by Genie and AI assistants | n/a |
| `enableChangeDataFeed` | Records row-level changes for downstream incremental processing | n/a |

## Constraints in action

```sql
INSERT INTO workspace.learn.orders (order_id, customer_id, order_ts, amount, status)
VALUES ('A-1', 'C-1', TIMESTAMP'2026-03-01 10:00:00', 25.00, 'shipped'),
       ('A-2', 'C-2', TIMESTAMP'2026-03-01 11:30:00', 12.50, DEFAULT);

SELECT * FROM workspace.learn.orders;      -- order_sk, order_date, status, _loaded_at all filled in

-- each of these fails, and NOTHING from that statement is written:
INSERT INTO workspace.learn.orders (order_id, customer_id, order_ts, amount) VALUES ('A-3', 'C-1', TIMESTAMP'2026-03-02 09:00:00', -5.00);
INSERT INTO workspace.learn.orders (order_id, customer_id, order_ts, amount, status) VALUES ('A-4', 'C-9', TIMESTAMP'2026-03-02 09:00:00', 5.00, 'lost');
INSERT INTO workspace.learn.orders (order_id, customer_id, order_ts, amount) VALUES ('A-5', NULL, TIMESTAMP'2026-03-02 09:00:00', 5.00);

-- the primary key is NOT enforced: this duplicate succeeds
INSERT INTO workspace.learn.orders (order_id, customer_id, order_ts, amount) VALUES ('A-1', 'C-1', TIMESTAMP'2026-03-03 09:00:00', 9.00);
SELECT order_id, COUNT(*) FROM workspace.learn.orders GROUP BY order_id HAVING COUNT(*) > 1;
```

> **Common mistake:** Assuming `PRIMARY KEY` prevents duplicates. On Databricks it doesn't: it's a declaration, not a guard. Uniqueness comes from your pipeline logic (`MERGE` on the key, dedupe with `ROW_NUMBER`) plus a data-quality check that **counts duplicates** after each load.

Constraints are all-or-nothing: one bad row fails the whole write. That's right for invariants that must never break, like amounts being positive. For "drop or quarantine bad rows but keep loading the good ones", use **pipeline expectations** (Phase 2) or a quarantine pattern.

## Surrogate keys vs. business keys

- A **business key** (`order_id`, `email`, `sku`) comes from the source and means something to people.
- A **surrogate key** (`order_sk`) is a meaningless integer the warehouse assigns.

Dimensional models (later in the course) join facts to dimensions on surrogate keys, because:
- business keys can be reused, changed, or collide across sources
- SCD Type 2 dimensions have **several rows per business key** (one per version), so each version needs its own key
- integer joins are compact and fast

Identity columns are one way to generate surrogate keys. Another is a deterministic hash: `xxhash64(source_system, order_id)`. Hashes are **reproducible**: rebuilding the table yields the same keys, which identity columns don't guarantee.

## Change data feed (CDF)

With CDF on, Delta records **row-level changes** for each version, so downstream jobs can process only what changed instead of re-reading the whole table.

```sql
UPDATE workspace.learn.orders SET status = 'shipped' WHERE order_id = 'A-2';
DELETE FROM workspace.learn.orders WHERE amount = 9.00;

SELECT order_id, status, amount, _change_type, _commit_version, _commit_timestamp
FROM table_changes('workspace.learn.orders', 1)    -- changes from version 1 onwards
ORDER BY _commit_version;
```

| `_change_type` | Meaning |
|---|---|
| `insert` | A new row |
| `update_preimage` | The row **before** an update |
| `update_postimage` | The row **after** an update |
| `delete` | A deleted row (with its last values) |

Downstream, a job reads changes since the last version it processed and MERGEs them into a gold table: **incremental processing** with no full rescans. You can also stream CDF: `spark.readStream.option("readChangeFeed", "true").table(...)`. You'll use this in the streaming/CDC lessons.

> **Note:** CDF only records changes made **after** it was enabled, and change data is cleaned up by `VACUUM` along with old files. It's a feed for consumers, not a permanent audit log.

## Documentation is part of the table

```sql
COMMENT ON TABLE workspace.learn.orders IS 'One row per customer order. Grain: order_id. Refreshed daily 06:00 UTC by job orders_daily.';
ALTER TABLE workspace.learn.orders ALTER COLUMN amount COMMENT 'Order total in USD, after discounts, before tax';
ALTER TABLE workspace.learn.orders SET TAGS ('domain' = 'sales', 'tier' = 'gold');
ALTER TABLE workspace.learn.orders ALTER COLUMN customer_id SET TAGS ('pii' = 'indirect');

DESCRIBE TABLE EXTENDED workspace.learn.orders;
SHOW TBLPROPERTIES workspace.learn.orders;
```

Comments and tags show up in [Catalog Explorer](ws:/explore/data) and in search. They're also used by **Genie** and the Databricks Assistant to write correct SQL. Tags drive governance policies: you can find every column tagged `pii`, and attribute-based access rules can act on tags. Teams that document their gold tables get far fewer "what does this column mean?" messages.

## Useful table properties

| Property | Effect |
|---|---|
| `delta.enableChangeDataFeed` | Record row-level changes |
| `delta.enableDeletionVectors` | Faster DELETE/UPDATE/MERGE (default on for new tables) |
| `delta.columnMapping.mode = 'name'` | Allows renaming and dropping columns |
| `delta.logRetentionDuration` / `delta.deletedFileRetentionDuration` | How far back time travel can go |
| `delta.appendOnly = true` | Rejects UPDATE/DELETE: good for audit/event tables |
| `delta.dataSkippingNumIndexedCols` or `delta.dataSkippingStatsColumns` | Which columns get min/max stats (the first 32 by default) |

> **On the job:** In a design review for a new table, people will ask:
> - What's the grain (one row per what)?
> - What's the key, and how is uniqueness guaranteed?
> - What are the clustering keys and why?
> - Who consumes it, and do they need a change feed?
> - Is there PII, and how is it tagged?
> - Who owns it?
>
> Put those answers in the table comment and you'll pass most reviews.

```quiz
Q: A table declares `CONSTRAINT pk PRIMARY KEY (order_id)`. You insert a row whose order_id already exists. What happens?
- [ ] The insert fails
- [ ] The existing row is replaced
- [x] The insert succeeds; primary keys are informational on Databricks
> PK/FK constraints aren't enforced. Guarantee uniqueness in pipeline logic and verify it with checks.

Q: An INSERT of 10,000 rows includes one row that violates a CHECK constraint. What's written?
- [ ] 9,999 rows
- [x] Nothing: the whole write fails
- [ ] All 10,000 rows, with a warning
> CHECK and NOT NULL are all-or-nothing. Use expectations or a quarantine pattern to drop bad rows and keep the good ones.

Q: Which `_change_type` values does an UPDATE produce in the change data feed? (choose all that apply)
- [x] update_preimage
- [x] update_postimage
- [ ] insert
- [ ] delete
> An update produces the before and after image of each changed row.

Q: Why might a team prefer `xxhash64(source, order_id)` over an IDENTITY column for a surrogate key?
- [x] Hash keys are reproducible if the table is rebuilt from scratch
- [ ] Hashes can never collide
- [ ] IDENTITY columns can't be joined on
> Rebuilding a table reassigns identity values, so every fact referencing the old keys breaks. Deterministic hashes give the same key every time, though collisions are theoretically possible.
```

## Checklist
- [ ] Create the `workspace.learn.orders` table with identity, generated, default and constraint columns
- [ ] Trigger each of the three constraint failures and confirm nothing was written
- [ ] Insert a duplicate primary key and find it with a duplicate check
- [ ] Update and delete rows, then read them back with `table_changes`
- [ ] Add a table comment, a column comment and tags, and find them in Catalog Explorer
