---
id: int-practice
title: Weekly SQL and PySpark practice
week: 12
minutes: 240
type: interview
workspace: SQL editor=/sql/editor
---
Do two or three of these a week throughout the plan, without looking at the solution first. Everything runs against `samples.tpch` in the [SQL editor](ws:/sql/editor) or a notebook.

## 1. Second-highest order per customer

<details><summary>Solution</summary>

```sql
SELECT o_custkey, o_orderkey, o_totalprice
FROM samples.tpch.orders
QUALIFY DENSE_RANK() OVER (PARTITION BY o_custkey ORDER BY o_totalprice DESC) = 2;
```
Interviewers will ask why `DENSE_RANK` and not `ROW_NUMBER`: it handles ties.
</details>

## 2. Customers who ordered in every year from 1993 to 1997

<details><summary>Solution</summary>

```sql
SELECT o_custkey
FROM samples.tpch.orders
WHERE o_orderdate >= DATE'1993-01-01' AND o_orderdate < DATE'1998-01-01'
GROUP BY o_custkey
HAVING COUNT(DISTINCT YEAR(o_orderdate)) = 5;
```
</details>

## 3. Gaps and islands: each customer's longest run of consecutive order months

<details><summary>Solution</summary>

```sql
WITH months AS (
  SELECT DISTINCT o_custkey, CAST(DATE_TRUNC('MONTH', o_orderdate) AS DATE) AS m   -- DATE_TRUNC returns a TIMESTAMP
  FROM samples.tpch.orders
),
grp AS (
  SELECT o_custkey, m,
         ADD_MONTHS(m, -CAST(ROW_NUMBER() OVER (PARTITION BY o_custkey ORDER BY m) AS INT)) AS island
  FROM months
)
SELECT o_custkey, MAX(run) AS longest_streak
FROM (SELECT o_custkey, island, COUNT(*) AS run FROM grp GROUP BY ALL)
GROUP BY o_custkey
ORDER BY longest_streak DESC
LIMIT 10;
```
Consecutive months minus their row number give the same "island" value. That's the trick to remember.
</details>

## 4. Each nation's share of its region's revenue

<details><summary>Solution</summary>

```sql
WITH nation_rev AS (
  SELECT r.r_name AS region, n.n_name AS nation, SUM(o.o_totalprice) AS revenue
  FROM samples.tpch.orders o
  JOIN samples.tpch.customer c ON c.c_custkey = o.o_custkey
  JOIN samples.tpch.nation n   ON n.n_nationkey = c.c_nationkey
  JOIN samples.tpch.region r   ON r.r_regionkey = n.n_regionkey
  GROUP BY ALL
)
SELECT region, nation,
       ROUND(100 * revenue / SUM(revenue) OVER (PARTITION BY region), 1) AS pct_of_region
FROM nation_rev
ORDER BY region, pct_of_region DESC;
```
</details>

## 5. PySpark: keep the latest record per key

<details><summary>Solution</summary>

```python
from pyspark.sql import functions as F, Window

orders = spark.table("samples.tpch.orders")
w = Window.partitionBy("o_custkey").orderBy(F.desc("o_orderdate"), F.desc("o_orderkey"))
latest = orders.withColumn("rn", F.row_number().over(w)).filter("rn = 1").drop("rn")
display(latest)
```
Add a tiebreaker column to the ordering, as here, so the result is deterministic.
</details>

## 6. PySpark: revenue pivoted by year for each region

<details><summary>Solution</summary>

```python
from pyspark.sql import functions as F

t = "samples.tpch."
df = (spark.table(t + "orders").withColumn("yr", F.year("o_orderdate"))
      .join(spark.table(t + "customer"), F.col("o_custkey") == F.col("c_custkey"))
      .join(spark.table(t + "nation"), F.col("c_nationkey") == F.col("n_nationkey"))
      .join(spark.table(t + "region"), F.col("n_regionkey") == F.col("r_regionkey"))
      .groupBy("r_name")
      .pivot("yr", list(range(1992, 1999)))     # listing values avoids an extra pass over the data
      .agg(F.round(F.sum("o_totalprice") / 1e6, 1)))
display(df)
```
</details>

## Checklist
- [ ] Solve problems 1–3 without looking
- [ ] Solve problems 4–6 without looking
- [ ] Redo any you missed a week later
- [ ] Work through the drill bank (next lesson) at 3–4 problems a week
