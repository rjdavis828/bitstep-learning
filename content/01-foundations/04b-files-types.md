---
id: p1-files-types
title: Reading files, schemas, data types and time zones
week: 2
minutes: 120
type: lesson
workspace: Catalog=/explore/data
---
Your first ticket on a data team is very often: "a vendor drops a CSV/JSON file every day; get it into a table". And most production data bugs come from types: money stored as floats, dates parsed in the wrong time zone, `"N/A"` strings in numeric columns. This lesson covers both.

## Volumes: where raw files live

A **volume** is a Unity Catalog object for **files** (not tables). Every file has a path like `/Volumes/<catalog>/<schema>/<volume>/<path>`, and access is governed by UC just like tables.

```sql
CREATE SCHEMA IF NOT EXISTS workspace.learn;
CREATE VOLUME IF NOT EXISTS workspace.learn.files;
```

Now generate some deliberately messy files to practise on. Run this in a Python cell:

```python
base = "/Volumes/workspace/learn/files/vendor"
dbutils.fs.mkdirs(base)

dbutils.fs.put(f"{base}/orders_2026-03-01.csv", """order_id,customer_id,order_ts,amount,currency,status
1001,C-17,2026-03-01 08:15:00,19.99,USD,shipped
1002,C-03,2026-03-01 09:02:13,250.00,USD,pending
1003,C-17,2026-03-01 23:59:59,N/A,USD,cancelled
1004,C-44,03/01/2026 10:00,42.50,EUR,shipped
1005,,2026-03-01 11:30:00,5.00,USD,shipped
""", overwrite=True)

dbutils.fs.put(f"{base}/orders_2026-03-02.csv", """order_id,customer_id,order_ts,amount,currency,status,coupon
1006,C-03,2026-03-02 07:45:00,88.10,USD,shipped,SPRING10
1007,C-08,2026-03-02 12:00:00,13.37,USD,returned,
""", overwrite=True)

display(dbutils.fs.ls(base))
```

You can also browse the files in [Catalog Explorer](ws:/explore/data) under `workspace → learn → files`, and upload your own files there with the UI.

## File formats you'll meet

| Format | Schema stored in file? | Columnar? | Splittable? | Notes |
|---|---|---|---|---|
| **CSV** | No (header names only, no types) | No | Yes, if uncompressed | Most common vendor format; most bugs |
| **JSON** (one object per line) | Implicit, per record | No | Yes (JSON Lines) | Nested data, APIs, events |
| **Parquet** | Yes, with types | **Yes** | Yes | The standard analytical file format |
| **Avro** | Yes | No (row-based) | Yes | Kafka, schema-registry pipelines |
| **Delta** | Yes, plus transaction log | Yes (it's Parquet) | Yes | What your tables are |
| **Text / binary** | No | No | Varies | Logs, PDFs, images (`binaryFile`) |

**Columnar** means values of each column are stored together, so a query selecting 3 of 50 columns reads roughly 3/50 of the bytes, and similar values compress well. This is why analytics uses Parquet/Delta, not CSV.

## Reading CSV the naive way, and why it bites

```python
naive = spark.read.option("header", True).option("inferSchema", True).csv(f"{base}/*.csv")
naive.printSchema()
display(naive)
```

Look closely at the result:
- `amount` is a **string**, because one row says `N/A`. Every downstream sum now needs a cast.
- `order_ts` has one value in a different format (`03/01/2026 10:00`).
- The `coupon` column from the second file may be missing: CSV readers take the header from one file and ignore columns the other files add.
- `inferSchema` read the data an extra time to guess types, which is slow on big folders, and the guess can **change between runs** as the data changes.

> **Common mistake:** Relying on `inferSchema` in production. Today the column is all integers and is inferred as `int`. Tomorrow a file has `"12A"` and the type silently becomes `string`, breaking every downstream job. Production pipelines declare schemas, or use Auto Loader's schema tracking (Phase 2).

## Reading CSV properly: explicit schema + bad-record handling

```python
from pyspark.sql import functions as F

schema = """
  order_id BIGINT, customer_id STRING, order_ts STRING, amount STRING,
  currency STRING, status STRING, coupon STRING
"""
raw = (spark.read
       .option("header", True)
       .option("mode", "PERMISSIVE")          # keep going on malformed rows (default)
       .option("rescuedDataColumn", "_rescued_data")   # Databricks: unparsed/extra data lands here instead of vanishing
       .schema(schema)
       .csv(f"{base}/*.csv")
       .withColumn("_source_file", F.col("_metadata.file_path")))   # which file each row came from
display(raw)
```

Notes:
- **Read raw columns as strings and convert in a separate step**, where you control what happens to bad values. That's the bronze → silver pattern you'll formalize in Phase 2.
- `_metadata.file_path` (also `file_name`, `file_modification_time`) records lineage per row. Always capture it when ingesting files.
- `mode` can be `PERMISSIVE` (default: keep the row, nulls for bad fields), `DROPMALFORMED` (silently drop, rarely what you want) or `FAILFAST` (error on the first bad row).

Now convert types **defensively**:

```python
from pyspark.sql import functions as F

typed = raw.select(
    "order_id",
    F.nullif(F.trim("customer_id"), F.lit("")).alias("customer_id"),
    F.coalesce(
        F.expr("try_to_timestamp(order_ts, 'yyyy-MM-dd HH:mm:ss')"),
        F.expr("try_to_timestamp(order_ts, 'MM/dd/yyyy HH:mm')"),
    ).alias("order_ts"),
    F.expr("try_cast(amount AS DECIMAL(12,2))").alias("amount"),
    F.upper("currency").alias("currency"),
    F.lower("status").alias("status"),
    "coupon", "_rescued_data", "_source_file",
)
display(typed)
```

Then **measure** what failed instead of guessing:

```python
display(typed.select(
    F.count("*").alias("rows"),
    F.count_if(F.col("order_ts").isNull()).alias("bad_ts"),
    F.count_if(F.col("amount").isNull()).alias("bad_amount"),
    F.count_if(F.col("customer_id").isNull()).alias("missing_customer"),
))
```

## The same thing in SQL: `read_files`

```sql
SELECT *, _metadata.file_name
FROM read_files(
  '/Volumes/workspace/learn/files/vendor/*.csv',
  format => 'csv',
  header => true,
  schema => 'order_id BIGINT, customer_id STRING, order_ts STRING, amount STRING, currency STRING, status STRING, coupon STRING'
);
```

`read_files` is a table-valued function. It's also what `CREATE TABLE … AS SELECT * FROM read_files(...)` and streaming tables use. Without `schema =>` it infers types and adds a `_rescued_data` column.

## Data types that matter

| Type | Use for | Watch out |
|---|---|---|
| `BIGINT` / `INT` | IDs, counts | IDs with leading zeros (`"00731"`) must stay `STRING` |
| `DECIMAL(p,s)` | **Money**, exact quantities | `p` = total digits, `s` = after the point; overflow errors under ANSI |
| `DOUBLE` / `FLOAT` | Measurements, ML features, ratios | **Never money**: `0.1 + 0.2 = 0.30000000000000004` |
| `STRING` | Text, codes | Trim and normalize case at ingestion |
| `DATE` | Calendar days | No time, no zone |
| `TIMESTAMP` | An **instant** in time (stored as UTC) | Displayed in the session time zone |
| `TIMESTAMP_NTZ` | A wall-clock reading with no zone ("09:00 local") | Doesn't shift with time zones |
| `BOOLEAN` | Flags | Three states: true, false, NULL |
| `ARRAY`, `STRUCT`, `MAP`, `VARIANT` | Nested / semi-structured data | Next lesson |

Try the float problem yourself:

```sql
SELECT 0.1D + 0.2D AS double_sum,                                   -- 0.30000000000000004
       CAST(0.1 AS DECIMAL(10,2)) + CAST(0.2 AS DECIMAL(10,2)) AS decimal_sum;   -- 0.30
```

Summing millions of float amounts drifts by cents, finance reconciliations fail, and someone spends a week hunting the difference. Use `DECIMAL` for money.

## Time zones: the bug factory

A `TIMESTAMP` is stored as an instant (UTC microseconds). It's **displayed and parsed** using the session time zone, `spark.sql.session.timeZone`. Serverless defaults to **UTC**.

```sql
SELECT current_timezone();

SELECT TIMESTAMP'2026-03-08 06:30:00' AS ts_utc,
       from_utc_timestamp(TIMESTAMP'2026-03-08 06:30:00', 'America/New_York') AS ny_wall_clock,
       to_date(from_utc_timestamp(TIMESTAMP'2026-03-08 03:30:00', 'America/New_York')) AS ny_business_day;
```

The last column shows the classic bug: an order at 03:30 UTC on March 8 belongs to **March 7** in New York. If you compute "daily revenue" in UTC for a US business, late-evening orders land on the wrong day.

Rules that keep you safe:
1. **Store** timestamps as `TIMESTAMP` (UTC instants). If a source sends local times without a zone, convert them at ingestion with the **source's** zone, and document it.
2. **Derive business dates** explicitly in the business time zone: `to_date(from_utc_timestamp(ts, 'America/New_York'))`.
3. **Never** rely on the cluster or session default for business logic. Write the zone in the code.
4. Watch daylight-saving days: some local days have 23 or 25 hours.

## Date/time functions cheat sheet

```sql
SELECT
  date_trunc('MONTH', TIMESTAMP'2026-03-17 14:05:00') AS month_start,   -- 2026-03-01 00:00:00
  CAST(date_trunc('MONTH', DATE'2026-03-17') AS DATE) AS month_start_date,
  last_day(DATE'2026-02-10')            AS end_of_feb,           -- 2026-02-28
  datediff(DATE'2026-03-17', DATE'2026-03-01') AS days_between,  -- 16
  date_add(DATE'2026-03-17', 30)        AS plus_30_days,
  add_months(DATE'2026-01-31', 1)       AS plus_1_month,         -- 2026-02-28
  dayofweek(DATE'2026-03-17')           AS dow,                  -- 1 = Sunday … 7 = Saturday
  date_format(TIMESTAMP'2026-03-17 14:05:00', 'yyyy-MM-dd HH:mm') AS formatted,
  to_date('17/03/2026', 'dd/MM/yyyy')   AS parsed;
```

`date_trunc` returns a **timestamp**. Cast to `DATE` when you group by days or months, or your "month" column shows `00:00:00` everywhere, and joins to `DATE` columns behave unexpectedly.

> **On the job:** When you onboard a new source, write a short **data contract** note: file format, delimiter, encoding, schema with types, primary key, time zone of every timestamp, expected daily volume, and who to contact. Half of all ingestion incidents are a violated assumption that nobody wrote down.

> **Free Edition:** Volumes, `read_files`, `dbutils.fs` and everything in this lesson work on Free Edition. Outbound internet is limited to trusted domains, so downloading arbitrary files from the web inside a notebook may be blocked. Upload them through Catalog Explorer instead.

```quiz
Q: A vendor's CSV has an `amount` column that's usually numeric but sometimes says "N/A". What's the most robust approach?
- [ ] Use inferSchema so Spark picks the right type
- [ ] Read with mode DROPMALFORMED
- [x] Read it as STRING, then convert with try_cast to DECIMAL and count the failures
- [ ] Read it as DOUBLE
> Land raw values as strings, convert in a controlled step, and measure how many values failed. Never silently drop or guess.

Q: Which type should store invoice amounts?
- [ ] DOUBLE
- [ ] FLOAT
- [x] DECIMAL(p, s)
- [ ] STRING
> Binary floating point can't represent most decimal fractions exactly. Sums drift. DECIMAL is exact.

Q: An order timestamp is 2026-03-08 03:30 UTC. Which business date is it for a New York company?
- [ ] 2026-03-08
- [x] 2026-03-07
- [ ] It depends on the cluster
> 03:30 UTC is the evening of March 7 in New York. Convert with from_utc_timestamp before taking the date.

Q: Why is columnar storage (Parquet/Delta) faster for analytics than CSV? (choose all that apply)
- [x] Queries read only the columns they need
- [x] Similar values stored together compress better
- [x] Files carry min/max statistics that enable skipping
- [ ] Columnar files can't contain nulls
> Column pruning, compression and statistics all reduce the bytes read.

Q: What does `_metadata.file_path` give you when reading files?
- [ ] The table's location
- [x] The source file each row came from
- [ ] The path of the Delta log
> A hidden metadata column. Capture it in bronze for lineage and debugging.
```

## Checklist
- [ ] Create the `workspace.learn` schema and `files` volume and generate the vendor files
- [ ] Read the CSVs naively and list three problems you see
- [ ] Re-read with an explicit schema, `_rescued_data` and `_metadata.file_path`
- [ ] Convert types with `try_cast`/`try_to_timestamp` and count failures per column
- [ ] Query the same files with `read_files` in SQL
- [ ] Reproduce the float-vs-decimal and UTC-vs-local-date examples
