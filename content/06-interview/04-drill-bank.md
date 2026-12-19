---
id: int-drills
title: "Drill bank: 40 SQL, PySpark and debugging problems"
week: 12
minutes: 900
type: interview
workspace: SQL editor=/sql/editor
---
These 40 problems are the patterns that come up again and again in data interviews and on the job. Data is `samples.tpch` (orders, customers, line items) and `samples.nyctaxi.trips`. Do **3–4 a week** from Phase 1 on, without looking. Time yourself: most should take under 10 minutes once you know the pattern.

**How to practise:**
- Say your approach out loud before writing (interviewers grade your thinking).
- Name the grain of your output first: "one row per customer per month".
- Check edge cases: NULLs, ties, empty groups, duplicates.

| Section | Problems |
|---|---|
| A. Joins and aggregation | 1–7 |
| B. Window functions | 8–16 |
| C. Dates and time series | 17–22 |
| D. Dedupe, SCD and data quality | 23–28 |
| E. PySpark | 29–34 |
| F. Find the bug | 35–40 |

## A. Joins and aggregation

### 1. Revenue by market segment in 1996, highest first

<details><summary>Solution</summary>

```sql
SELECT c.c_mktsegment, ROUND(SUM(o.o_totalprice), 2) AS revenue
FROM samples.tpch.orders o JOIN samples.tpch.customer c ON c.c_custkey = o.o_custkey
WHERE o.o_orderdate >= DATE'1996-01-01' AND o.o_orderdate < DATE'1997-01-01'
GROUP BY c.c_mktsegment
ORDER BY revenue DESC;
```
</details>

### 2. Nations with more customers than the average nation, with customer count and average account balance

<details><summary>Solution</summary>

```sql
SELECT n.n_name, COUNT(*) AS customers, ROUND(AVG(c.c_acctbal), 2) AS avg_balance
FROM samples.tpch.customer c JOIN samples.tpch.nation n ON n.n_nationkey = c.c_nationkey
GROUP BY n.n_name
HAVING COUNT(*) > (SELECT COUNT(*) / COUNT(DISTINCT c_nationkey) FROM samples.tpch.customer)
ORDER BY customers DESC;
```
`HAVING` filters groups after aggregation; `WHERE` filters rows before. A scalar subquery gives the threshold without hard-coding it.
</details>

### 3. Share of orders per order priority (percent of total, one decimal)

<details><summary>Solution</summary>

```sql
SELECT o_orderpriority, COUNT(*) AS orders,
       ROUND(100 * COUNT(*) / SUM(COUNT(*)) OVER (), 1) AS pct
FROM samples.tpch.orders
GROUP BY o_orderpriority
ORDER BY o_orderpriority;
```
A window over an aggregate (`SUM(COUNT(*)) OVER ()`) gives the grand total without a subquery.
</details>

### 4. Net revenue per order from line items: `extendedprice × (1 − discount)`. Top 5 orders

<details><summary>Solution</summary>

```sql
SELECT l_orderkey, ROUND(SUM(l_extendedprice * (1 - l_discount)), 2) AS net_revenue
FROM samples.tpch.lineitem
GROUP BY l_orderkey
ORDER BY net_revenue DESC
LIMIT 5;
```
</details>

### 5. Suppliers that supply parts but never had a line item shipped by AIR

<details><summary>Solution</summary>

```sql
SELECT s.s_suppkey, s.s_name
FROM samples.tpch.supplier s
WHERE NOT EXISTS (
  SELECT 1 FROM samples.tpch.lineitem l
  WHERE l.l_suppkey = s.s_suppkey AND l.l_shipmode = 'AIR');
```
`NOT EXISTS` (or `LEFT ANTI JOIN`) is NULL-safe; `NOT IN` is not.
</details>

### 6. Conditional aggregation: per year, count of orders by status F, O and P in separate columns

<details><summary>Solution</summary>

```sql
SELECT YEAR(o_orderdate) AS yr,
       COUNT_IF(o_orderstatus = 'F') AS finished,
       COUNT_IF(o_orderstatus = 'O') AS open,
       COUNT_IF(o_orderstatus = 'P') AS partial
FROM samples.tpch.orders
GROUP BY ALL
ORDER BY yr;
```
`COUNT_IF` / `SUM(CASE WHEN … THEN 1 ELSE 0 END)` / `COUNT(*) FILTER (WHERE …)` are equivalent.
</details>

### 7. Fan-out check: does joining orders to line items change total order value? Explain

<details><summary>Solution</summary>

```sql
SELECT (SELECT SUM(o_totalprice) FROM samples.tpch.orders) AS true_total,
       (SELECT SUM(o.o_totalprice) FROM samples.tpch.orders o
          JOIN samples.tpch.lineitem l ON l.l_orderkey = o.o_orderkey) AS fanned_out_total;
```
Each order has several line items, so the join repeats `o_totalprice` once per line: the classic fan-out. Aggregate line items to order grain **before** joining, or sum line-level measures only.
</details>

## B. Window functions

### 8. Rank customers by lifetime value within each market segment; return the top 3 per segment

<details><summary>Solution</summary>

```sql
WITH ltv AS (
  SELECT c.c_mktsegment, c.c_custkey, SUM(o.o_totalprice) AS ltv
  FROM samples.tpch.orders o JOIN samples.tpch.customer c ON c.c_custkey = o.o_custkey
  GROUP BY ALL)
SELECT * FROM ltv
QUALIFY RANK() OVER (PARTITION BY c_mktsegment ORDER BY ltv DESC) <= 3;
```
</details>

### 9. For each order, the customer's previous order date and days between orders

<details><summary>Solution</summary>

```sql
SELECT o_custkey, o_orderkey, o_orderdate,
       LAG(o_orderdate) OVER (PARTITION BY o_custkey ORDER BY o_orderdate, o_orderkey) AS prev_date,
       datediff(o_orderdate, LAG(o_orderdate) OVER (PARTITION BY o_custkey ORDER BY o_orderdate, o_orderkey)) AS days_since_prev
FROM samples.tpch.orders;
```
Add a tie-breaker (`o_orderkey`) so the order is deterministic when dates repeat.
</details>

### 10. 7-day moving average of daily order count (1997)

<details><summary>Solution</summary>

```sql
WITH daily AS (
  SELECT o_orderdate AS d, COUNT(*) AS orders
  FROM samples.tpch.orders
  WHERE o_orderdate >= DATE'1997-01-01' AND o_orderdate < DATE'1998-01-01'
  GROUP BY 1)
SELECT d, orders,
       ROUND(AVG(orders) OVER (ORDER BY d ROWS BETWEEN 6 PRECEDING AND CURRENT ROW), 1) AS ma7
FROM daily ORDER BY d;
```
`ROWS` counts rows; if days can be missing, build a date spine first (problem 18) or use `RANGE BETWEEN INTERVAL 6 DAYS PRECEDING AND CURRENT ROW`.
</details>

### 11. Each customer's first order and its value

<details><summary>Solution</summary>

```sql
SELECT o_custkey, o_orderkey, o_orderdate, o_totalprice
FROM samples.tpch.orders
QUALIFY ROW_NUMBER() OVER (PARTITION BY o_custkey ORDER BY o_orderdate, o_orderkey) = 1;
```
</details>

### 12. Cumulative revenue per customer over time, and the order at which they passed 500,000

<details><summary>Solution</summary>

```sql
WITH running AS (
  SELECT o_custkey, o_orderkey, o_orderdate,
         SUM(o_totalprice) OVER (PARTITION BY o_custkey ORDER BY o_orderdate, o_orderkey
                                 ROWS UNBOUNDED PRECEDING) AS cum_rev
  FROM samples.tpch.orders)
SELECT * FROM running
WHERE cum_rev >= 500000
QUALIFY ROW_NUMBER() OVER (PARTITION BY o_custkey ORDER BY o_orderdate, o_orderkey) = 1;
```
</details>

### 13. Percentile buckets: split customers into 4 quartiles by account balance; average balance per quartile

<details><summary>Solution</summary>

```sql
SELECT quartile, COUNT(*) AS customers, ROUND(AVG(c_acctbal), 2) AS avg_balance
FROM (SELECT c_acctbal, NTILE(4) OVER (ORDER BY c_acctbal) AS quartile FROM samples.tpch.customer)
GROUP BY quartile ORDER BY quartile;
```
</details>

### 14. Month-over-month revenue growth per region

<details><summary>Solution</summary>

```sql
WITH m AS (
  SELECT r.r_name, CAST(DATE_TRUNC('MONTH', o.o_orderdate) AS DATE) AS month, SUM(o.o_totalprice) AS rev
  FROM samples.tpch.orders o
  JOIN samples.tpch.customer c ON c.c_custkey = o.o_custkey
  JOIN samples.tpch.nation n   ON n.n_nationkey = c.c_nationkey
  JOIN samples.tpch.region r   ON r.r_regionkey = n.n_regionkey
  GROUP BY ALL)
SELECT r_name, month, rev,
       ROUND(100 * try_divide(rev - LAG(rev) OVER (PARTITION BY r_name ORDER BY month),
                              LAG(rev) OVER (PARTITION BY r_name ORDER BY month)), 1) AS mom_pct
FROM m ORDER BY r_name, month;
```
</details>

### 15. Orders whose value is more than 3× the customer's average order value

<details><summary>Solution</summary>

```sql
SELECT o_custkey, o_orderkey, o_totalprice
FROM samples.tpch.orders
QUALIFY o_totalprice > 3 * AVG(o_totalprice) OVER (PARTITION BY o_custkey);
```
</details>

### 16. Sessionize taxi pickups by pickup zip: a new "session" starts after a 30-minute gap

<details><summary>Solution</summary>

```sql
WITH t AS (
  SELECT pickup_zip, tpep_pickup_datetime AS ts,
         CASE WHEN LAG(tpep_pickup_datetime) OVER (PARTITION BY pickup_zip ORDER BY tpep_pickup_datetime) IS NULL
                OR tpep_pickup_datetime - LAG(tpep_pickup_datetime) OVER (PARTITION BY pickup_zip ORDER BY tpep_pickup_datetime)
                   > INTERVAL 30 MINUTES
              THEN 1 ELSE 0 END AS new_session
  FROM samples.nyctaxi.trips)
SELECT pickup_zip, ts,
       SUM(new_session) OVER (PARTITION BY pickup_zip ORDER BY ts ROWS UNBOUNDED PRECEDING) AS session_id
FROM t;
```
Flag session starts with `LAG`, then a running `SUM` numbers the sessions. Memorize this pattern.
</details>

## C. Dates and time series

### 17. Orders per weekday name, Monday first

<details><summary>Solution</summary>

```sql
SELECT date_format(o_orderdate, 'EEEE') AS weekday, COUNT(*) AS orders
FROM samples.tpch.orders
GROUP BY ALL
ORDER BY (dayofweek(MIN(o_orderdate)) + 5) % 7;     -- dayofweek: 1 = Sunday … 7 = Saturday
```
</details>

### 18. Daily order counts for Jan 1998 including days with zero orders (date spine)

<details><summary>Solution</summary>

```sql
WITH spine AS (SELECT explode(sequence(DATE'1998-01-01', DATE'1998-01-31', INTERVAL 1 DAY)) AS d)
SELECT s.d, COUNT(o.o_orderkey) AS orders
FROM spine s LEFT JOIN samples.tpch.orders o ON o.o_orderdate = s.d
GROUP BY s.d ORDER BY s.d;
```
`COUNT(o.o_orderkey)` counts only matches; `COUNT(*)` would show 1 for empty days.
</details>

### 19. Average shipping delay (ship date − order date) by ship mode

<details><summary>Solution</summary>

```sql
SELECT l.l_shipmode, ROUND(AVG(datediff(l.l_shipdate, o.o_orderdate)), 1) AS avg_days
FROM samples.tpch.lineitem l JOIN samples.tpch.orders o ON o.o_orderkey = l.l_orderkey
GROUP BY ALL ORDER BY avg_days;
```
</details>

### 20. Share of line items delivered late (receipt date after commit date), by year

<details><summary>Solution</summary>

```sql
SELECT YEAR(l_shipdate) AS yr, ROUND(100 * AVG(CASE WHEN l_receiptdate > l_commitdate THEN 1 ELSE 0 END), 1) AS pct_late
FROM samples.tpch.lineitem GROUP BY ALL ORDER BY yr;
```
</details>

### 21. Taxi trips per hour of day, with average fare, for weekdays vs. weekends

<details><summary>Solution</summary>

```sql
SELECT CASE WHEN dayofweek(tpep_pickup_datetime) IN (1, 7) THEN 'weekend' ELSE 'weekday' END AS day_type,
       hour(tpep_pickup_datetime) AS hr, COUNT(*) AS trips, ROUND(AVG(fare_amount), 2) AS avg_fare
FROM samples.nyctaxi.trips
GROUP BY ALL ORDER BY day_type, hr;
```
</details>

### 22. Cohort retention: customers by first-order year, and how many ordered again in each later year

<details><summary>Solution</summary>

```sql
WITH firsts AS (SELECT o_custkey, MIN(YEAR(o_orderdate)) AS cohort FROM samples.tpch.orders GROUP BY 1),
activity AS (SELECT DISTINCT o_custkey, YEAR(o_orderdate) AS yr FROM samples.tpch.orders)
SELECT f.cohort, a.yr - f.cohort AS years_since, COUNT(*) AS active_customers,
       ROUND(100 * COUNT(*) / FIRST_VALUE(COUNT(*)) OVER (PARTITION BY f.cohort ORDER BY a.yr - f.cohort), 1) AS pct_of_cohort
FROM firsts f JOIN activity a USING (o_custkey)
GROUP BY ALL ORDER BY f.cohort, years_since;
```
</details>

## D. Dedupe, SCD and data quality

Create a small messy table first:

```sql
CREATE SCHEMA IF NOT EXISTS workspace.drills;
CREATE OR REPLACE TABLE workspace.drills.customer_updates AS
SELECT * FROM VALUES
  (1, 'Austin', 'gold',   TIMESTAMP'2026-01-01 10:00:00'),
  (1, 'Austin', 'gold',   TIMESTAMP'2026-01-01 10:00:00'),   -- exact duplicate
  (1, 'Denver', 'gold',   TIMESTAMP'2026-02-01 09:00:00'),
  (2, 'Boston', 'silver', TIMESTAMP'2026-01-15 12:00:00'),
  (2, NULL,     'gold',   TIMESTAMP'2026-03-01 08:00:00'),
  (3, 'Miami',  'bronze', TIMESTAMP'2026-01-20 15:00:00')
AS t(customer_id, city, tier, updated_at);
```

### 23. Latest row per customer

<details><summary>Solution</summary>

```sql
SELECT * FROM workspace.drills.customer_updates
QUALIFY ROW_NUMBER() OVER (PARTITION BY customer_id ORDER BY updated_at DESC) = 1;
```
If two rows tie on `updated_at`, add a deterministic tie-breaker (e.g. ingestion time, file name).
</details>

### 24. Find exact duplicate rows and how many copies each has

<details><summary>Solution</summary>

```sql
SELECT *, COUNT(*) AS copies
FROM workspace.drills.customer_updates
GROUP BY ALL
HAVING COUNT(*) > 1;
```
</details>

### 25. Build SCD2 validity ranges (valid_from, valid_to, is_current) from the updates

<details><summary>Solution</summary>

```sql
WITH dedup AS (SELECT DISTINCT * FROM workspace.drills.customer_updates)
SELECT customer_id, city, tier,
       updated_at AS valid_from,
       LEAD(updated_at) OVER (PARTITION BY customer_id ORDER BY updated_at) AS valid_to,
       LEAD(updated_at) OVER (PARTITION BY customer_id ORDER BY updated_at) IS NULL AS is_current
FROM dedup ORDER BY customer_id, valid_from;
```
`valid_to` is exclusive: a fact at time *t* matches where `valid_from <= t < valid_to` (or `valid_to IS NULL`).
</details>

### 26. Keep only rows where something actually changed (drop consecutive repeats of the same city and tier)

<details><summary>Solution</summary>

```sql
WITH d AS (SELECT DISTINCT * FROM workspace.drills.customer_updates)
SELECT * FROM d
QUALIFY LAG(updated_at) OVER (PARTITION BY customer_id ORDER BY updated_at) IS NULL      -- always keep the first row
     OR NOT (city <=> LAG(city) OVER (PARTITION BY customer_id ORDER BY updated_at)
             AND tier <=> LAG(tier) OVER (PARTITION BY customer_id ORDER BY updated_at));
```
`<=>` is null-safe equality: `NULL <=> NULL` is true. With plain `=`, NULLs never compare equal.
</details>

### 27. A data quality report: per column, NULL count and distinct count, in one query

<details><summary>Solution</summary>

```sql
SELECT 'city' AS col, COUNT_IF(city IS NULL) AS nulls, COUNT(DISTINCT city) AS distinct_values FROM workspace.drills.customer_updates
UNION ALL
SELECT 'tier', COUNT_IF(tier IS NULL), COUNT(DISTINCT tier) FROM workspace.drills.customer_updates
UNION ALL
SELECT 'updated_at', COUNT_IF(updated_at IS NULL), COUNT(DISTINCT updated_at) FROM workspace.drills.customer_updates;
```
For wide tables, generate this SQL with Python over `df.columns`.
</details>

### 28. Write an idempotent MERGE that applies the latest update per customer to a `dim` table

<details><summary>Solution</summary>

```sql
CREATE TABLE IF NOT EXISTS workspace.drills.dim_customer (customer_id INT, city STRING, tier STRING, updated_at TIMESTAMP);

MERGE INTO workspace.drills.dim_customer t
USING (SELECT * FROM workspace.drills.customer_updates
       QUALIFY ROW_NUMBER() OVER (PARTITION BY customer_id ORDER BY updated_at DESC) = 1) s
ON t.customer_id = s.customer_id
WHEN MATCHED AND s.updated_at > t.updated_at THEN UPDATE SET *
WHEN NOT MATCHED THEN INSERT *;
```
Run it twice: the second run changes nothing. The source is deduplicated, and the `updated_at` guard stops older data overwriting newer.
</details>

## E. PySpark

### 29. Read `samples.tpch.orders`, keep 1995 orders, add `order_month`, and count orders per month, using only the DataFrame API

<details><summary>Solution</summary>

```python
from pyspark.sql import functions as F
(spark.table("samples.tpch.orders")
   .where((F.col("o_orderdate") >= "1995-01-01") & (F.col("o_orderdate") < "1996-01-01"))
   .withColumn("order_month", F.trunc("o_orderdate", "month"))
   .groupBy("order_month").count()
   .orderBy("order_month")
   .show())
```
</details>

### 30. Top 3 customers per nation with a window in PySpark

<details><summary>Solution</summary>

```python
from pyspark.sql import Window, functions as F
ltv = (spark.table("samples.tpch.orders").groupBy("o_custkey").agg(F.sum("o_totalprice").alias("ltv"))
       .join(spark.table("samples.tpch.customer"), F.col("o_custkey") == F.col("c_custkey")))
w = Window.partitionBy("c_nationkey").orderBy(F.desc("ltv"))
display(ltv.withColumn("rk", F.row_number().over(w)).where("rk <= 3"))
```
</details>

### 31. Write a reusable function `add_dq_flags(df, rules: dict[str, str])` that adds one boolean column per SQL rule, plus `is_valid`

<details><summary>Solution</summary>

```python
from functools import reduce
from pyspark.sql import DataFrame, functions as F

def add_dq_flags(df: DataFrame, rules: dict) -> DataFrame:
    for name, expr in rules.items():
        df = df.withColumn(f"dq_{name}", F.coalesce(F.expr(expr), F.lit(False)))   # NULL result → failed
    return df.withColumn("is_valid", reduce(lambda a, b: a & b, [F.col(f"dq_{n}") for n in rules]))

checked = add_dq_flags(spark.table("samples.nyctaxi.trips"),
                       {"positive_fare": "fare_amount > 0", "has_zip": "pickup_zip IS NOT NULL",
                        "sane_distance": "trip_distance BETWEEN 0 AND 100"})
checked.groupBy("is_valid").count().show()
```
`coalesce(…, False)` matters: a rule on a NULL column returns NULL, which must count as a failure.
</details>

### 32. Flatten nested JSON: given `{"order": {"id": 1, "items": [{"sku": "A", "qty": 2}]}}` strings, produce one row per item

<details><summary>Solution</summary>

```python
from pyspark.sql import functions as F
raw = spark.createDataFrame([('{"order": {"id": 1, "items": [{"sku": "A", "qty": 2}, {"sku": "B", "qty": 1}]}}',)], "json string")
schema = "`order` STRUCT<id INT, items ARRAY<STRUCT<sku STRING, qty INT>>>"   # backticks: ORDER is a reserved word
(raw.select(F.from_json("json", schema).alias("j"))
    .select(F.col("j.order.id").alias("order_id"), F.explode_outer("j.order.items").alias("item"))
    .select("order_id", "item.sku", "item.qty")
    .show())
```
`explode_outer` keeps orders with an empty or NULL item list; `explode` drops them.
</details>

### 33. Union two DataFrames whose columns are in a different order and one has an extra column

<details><summary>Solution</summary>

```python
a = spark.createDataFrame([(1, "x")], "id int, name string")
b = spark.createDataFrame([("y", 2, True)], "name string, id int, vip boolean")
a.unionByName(b, allowMissingColumns=True).show()
```
`union` matches by **position** and would silently mix columns; `unionByName` matches by name.
</details>

### 34. Explain the plan: which join strategy does Spark pick for orders ⋈ nation, and why?

<details><summary>Solution</summary>

```python
o = spark.table("samples.tpch.orders"); c = spark.table("samples.tpch.customer"); n = spark.table("samples.tpch.nation")
o.join(c, o.o_custkey == c.c_custkey).join(n, c.c_nationkey == n.n_nationkey).explain()
```
`nation` has 25 rows, so it's **broadcast** (BroadcastHashJoin): no shuffle of the big side. Orders ⋈ customer is big-to-big, so it's usually a shuffle (sort-merge or shuffled hash) join, unless AQE finds a side small enough at runtime.
</details>

## F. Find the bug

Each snippet runs, but it's wrong. Find the bug, then fix it.

### 35. "Customers with no orders" returns zero rows

```sql
SELECT COUNT(*) FROM samples.tpch.customer
WHERE c_custkey NOT IN (SELECT o_custkey FROM samples.tpch.orders);
```

<details><summary>Answer</summary>

If the subquery ever returns a NULL, `NOT IN` evaluates to NULL for every row, so nothing is returned. tpch has no NULL keys, so this one happens to work, but in real data it's a time bomb. Use `NOT EXISTS` or `LEFT ANTI JOIN`.
</details>

### 36. Revenue per day is too low for some days

```sql
SELECT o.o_orderdate, SUM(l.l_extendedprice) AS revenue
FROM samples.tpch.orders o
JOIN samples.tpch.lineitem l ON l.l_orderkey = o.o_orderkey AND l.l_returnflag = 'N'
GROUP BY 1;
```

<details><summary>Answer</summary>

In TPC-H, `l_returnflag` is `'R'` (returned) or `'A'` (accepted) for items received up to mid-1995, and `'N'` after that. So `= 'N'` doesn't mean "not returned": it drops **every item received before mid-1995**, wiping out whole days, not just returns. Check what a code means before filtering on it. The query also ignores `l_discount`. "Revenue" needs a definition: gross (`extendedprice`) or net (`× (1 − discount)`), and with or without returns. Ask, then name the column `net_revenue_excl_returns`. Wrong numbers are often undefined numbers.
</details>

### 37. The "latest status" query returns several rows per order

```sql
SELECT order_id, status, updated_ts
FROM silver_events
QUALIFY RANK() OVER (PARTITION BY order_id ORDER BY updated_ts DESC) = 1;
```

<details><summary>Answer</summary>

`RANK` gives ties the same rank, so two events with the same `updated_ts` both get rank 1. Use `ROW_NUMBER()` with a deterministic tie-breaker (`ORDER BY updated_ts DESC, ingest_time DESC`).
</details>

### 38. A left join "loses" customers

```sql
SELECT c.c_custkey, COUNT(o.o_orderkey) AS orders_1998
FROM samples.tpch.customer c
LEFT JOIN samples.tpch.orders o ON o.o_custkey = c.c_custkey
WHERE YEAR(o.o_orderdate) = 1998
GROUP BY c.c_custkey;
```

<details><summary>Answer</summary>

The `WHERE` on the right-hand table removes the NULL rows produced for customers without 1998 orders, turning the LEFT JOIN into an INNER JOIN. Move the condition into `ON`: `… ON o.o_custkey = c.c_custkey AND o.o_orderdate >= DATE'1998-01-01' AND o.o_orderdate < DATE'1999-01-01'`.
</details>

### 39. A PySpark filter meant to remove negative fares also silently drops NULL fares

```python
df.where(~(F.col("fare_amount") < 0))
```

<details><summary>Answer</summary>

For NULL `fare_amount`, `fare_amount < 0` is NULL, and `~NULL` is NULL, so `where` **drops** those rows silently. That's surprising if you meant "everything except negatives". Be explicit: `df.where((F.col("fare_amount") >= 0) | F.col("fare_amount").isNull())`, or quarantine NULLs on purpose.
</details>

### 40. The daily job doubles yesterday's numbers when it's re-run

```python
(spark.table("silver.orders").where(f"order_date = '{run_date}'")
   .groupBy("order_date").agg(F.sum("amount").alias("revenue"))
   .write.mode("append").saveAsTable("gold.daily_revenue"))
```

<details><summary>Answer</summary>

`append` isn't idempotent: every re-run (retries, repair runs, backfills) adds another row for the same day. Use `.mode("overwrite").option("replaceWhere", f"order_date = '{run_date}'")`, or a `MERGE` on `order_date`.
</details>

```quiz
Q: Which pattern numbers sessions after a 30-minute inactivity gap?
- [x] Flag new sessions with LAG, then a running SUM of the flags
- [ ] GROUP BY DATE_TRUNC('HOUR', ts)
- [ ] NTILE(30)
> LAG + running SUM is the gaps-and-islands / sessionization pattern.

Q: A LEFT JOIN with a WHERE condition on the right table's column behaves like…
- [x] An INNER JOIN, because rows with NULLs on the right are filtered out
- [ ] A FULL OUTER JOIN
- [ ] A CROSS JOIN
> Put conditions on the right-hand table in the ON clause.

Q: Why prefer unionByName over union in PySpark?
- [x] union matches columns by position and can silently mix them up
- [ ] unionByName is faster
- [ ] union removes duplicates
> Positional unions are a classic silent bug when schemas evolve.
```

## Checklist
- [ ] Section A: solve problems 1–7
- [ ] Section B: solve problems 8–16
- [ ] Section C: solve problems 17–22
- [ ] Section D: solve problems 23–28
- [ ] Section E: solve problems 29–34
- [ ] Section F: find all six bugs
- [ ] Redo every problem you missed a week later, timed
