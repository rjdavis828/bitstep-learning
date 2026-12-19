---
id: p1-spark-sql
title: Spark SQL for data engineers, and when to use it instead of PySpark
week: 2
minutes: 120
type: lesson
workspace: SQL editor=/sql/editor
---
On Databricks a huge share of production code is SQL: pipelines, dashboards, metric definitions, ad-hoc investigations. Spark SQL and PySpark compile to **the same plans** and run on the same engine. **Neither is faster.** Choose based on who reads the code and what it needs to do.

| Use SQL when… | Use PySpark when… |
|---|---|
| The logic is set-based: joins, filters, aggregates | You need loops, functions, or config-driven column lists |
| Analysts, dashboards or metric views will reuse it | You want unit tests around transformation functions |
| You're writing declarative pipelines in SQL | You're mixing in Python libraries or calling APIs |
| A reviewer who knows SQL but not Python must approve it | You're generating logic dynamically (e.g. 50 similar tables) |

## How a SQL query is evaluated

Queries are **written** in one order and **evaluated** in another. Knowing the evaluation order explains most "column not found" errors:

```mermaid
flowchart LR
  F["1 FROM / JOIN"] --> W["2 WHERE"] --> G["3 GROUP BY"] --> H["4 HAVING"] --> WF["5 window functions"] --> Q["6 QUALIFY"] --> S["7 SELECT / aliases"] --> D["8 DISTINCT"] --> O["9 ORDER BY"] --> L["10 LIMIT"]
```

- `WHERE` filters **rows before** grouping. `HAVING` filters **groups after** aggregation. `QUALIFY` filters **after window functions**.
- You can't use a `SELECT` alias in `WHERE`, because `SELECT` runs later. Repeat the expression or move it into a CTE. Databricks is lenient elsewhere: it lets you reference aliases in `GROUP BY`, `HAVING`, `QUALIFY` and later in the same `SELECT` list. Knowing the real order keeps you out of trouble in other databases and in interviews.

## Mixing SQL and Python

```python
from pyspark.sql import functions as F

clean = (spark.table("samples.nyctaxi.trips")
         .filter("fare_amount > 0")
         .withColumn("pickup_hour", F.hour("tpep_pickup_datetime")))

clean.createOrReplaceTempView("clean_trips")   # visible to SQL in this session only

top = spark.sql(
    """
    SELECT pickup_zip, COUNT(*) AS trips
    FROM clean_trips
    WHERE pickup_hour BETWEEN :start_hour AND :end_hour
    GROUP BY pickup_zip
    ORDER BY trips DESC
    LIMIT 10
    """,
    args={"start_hour": 7, "end_hour": 9},
)
display(top)
```

- **Always pass values as parameters** (`:name` + `args=`), never with f-strings. This avoids SQL injection and quoting bugs. For identifiers like table names, use `IDENTIFIER(:table_name)`.
- A **temp view** is a named query that lives only in the current session. It's gone when the notebook detaches, and other notebooks and jobs can't see it. Global temp views aren't supported on serverless. For anything shared, create a real **view** or **table** in Unity Catalog.
- In a notebook, a `%sql` cell can read Python temp views, and `_sqldf` holds the result of the last `%sql` cell as a DataFrame.

## CTEs: write SQL like a pipeline

Long queries should read top to bottom, one step per CTE, just like chained DataFrame calls:

```sql
WITH orders_1997 AS (
  SELECT o_orderkey, o_custkey, o_totalprice, o_orderdate
  FROM samples.tpch.orders
  WHERE o_orderdate >= DATE'1997-01-01' AND o_orderdate < DATE'1998-01-01'   -- range, not YEAR(): lets data skipping work
),
customer_revenue AS (
  SELECT o_custkey, SUM(o_totalprice) AS revenue, COUNT(*) AS orders
  FROM orders_1997
  GROUP BY o_custkey
),
ranked AS (
  SELECT *, NTILE(10) OVER (ORDER BY revenue DESC) AS decile
  FROM customer_revenue
)
SELECT decile, COUNT(*) AS customers, ROUND(SUM(revenue)) AS revenue, ROUND(AVG(orders), 1) AS avg_orders
FROM ranked
GROUP BY decile
ORDER BY decile;
```

> **Tip:** Filter on a **range** (`col >= x AND col < y`) instead of wrapping the column in a function (`YEAR(col) = 1997`). Engines can't use min/max file statistics on a function of a column, so the range version can skip files and the function version can't.

## Databricks SQL features worth knowing

```sql
-- QUALIFY: filter on a window function without a subquery
SELECT o_custkey, o_orderkey, o_totalprice
FROM samples.tpch.orders
QUALIFY ROW_NUMBER() OVER (PARTITION BY o_custkey ORDER BY o_totalprice DESC) = 1;

-- GROUP BY ALL: group by every non-aggregated column
SELECT o_orderstatus, YEAR(o_orderdate) AS yr, COUNT(*) AS n
FROM samples.tpch.orders
GROUP BY ALL;

-- PIVOT: rows to columns
SELECT * FROM (
  SELECT YEAR(o_orderdate) AS yr, o_orderpriority, o_totalprice FROM samples.tpch.orders
) PIVOT (SUM(o_totalprice) FOR o_orderpriority IN ('1-URGENT' AS urgent, '2-HIGH' AS high, '3-MEDIUM' AS medium, '4-NOT SPECIFIED' AS not_specified, '5-LOW' AS low));

-- FILTER clause: conditional aggregates, cleaner than SUM(CASE WHEN …)
SELECT YEAR(o_orderdate) AS yr,
       COUNT(*) FILTER (WHERE o_orderstatus = 'F') AS fulfilled,
       SUM(o_totalprice) FILTER (WHERE o_orderpriority = '1-URGENT') AS urgent_revenue
FROM samples.tpch.orders GROUP BY ALL ORDER BY yr;

-- EXCEPT columns: everything but a few
SELECT * EXCEPT (o_comment, o_clerk) FROM samples.tpch.orders LIMIT 5;

-- Safe operations that return NULL instead of failing under ANSI mode
SELECT try_divide(10, 0), try_cast('abc' AS INT), try_to_timestamp('not a date');
```

## Patterns you'll write over and over

**1. Deduplicate: keep the latest row per key.**

```sql
SELECT *
FROM samples.tpch.orders
QUALIFY ROW_NUMBER() OVER (PARTITION BY o_custkey ORDER BY o_orderdate DESC, o_orderkey DESC) = 1;
```

The tie-breaker (`o_orderkey DESC`) makes the result **deterministic**. Without it, two rows on the same date could swap between runs.

**2. Date spine: fill in days with zero activity.** Dashboards need a row for every day, even days with no orders:

```sql
WITH days AS (
  SELECT explode(sequence(DATE'1998-07-20', DATE'1998-08-10', INTERVAL 1 DAY)) AS day
),
daily AS (
  SELECT o_orderdate AS day, COUNT(*) AS orders
  FROM samples.tpch.orders
  WHERE o_orderdate >= DATE'1998-07-01'
  GROUP BY ALL
)
SELECT d.day, COALESCE(daily.orders, 0) AS orders
FROM days d LEFT JOIN daily USING (day)
ORDER BY d.day;
```

TPC-H orders stop on 1998-08-02, so 08-03 to 08-10 come back with zeros instead of disappearing.

**3. Gaps and islands: consecutive-day streaks.** A classic interview question:

```sql
WITH d AS (SELECT DISTINCT o_custkey, o_orderdate FROM samples.tpch.orders WHERE o_custkey < 2000),
g AS (
  SELECT *, date_sub(o_orderdate, CAST(ROW_NUMBER() OVER (PARTITION BY o_custkey ORDER BY o_orderdate) AS INT)) AS grp
  FROM d
)
SELECT o_custkey, MIN(o_orderdate) AS streak_start, COUNT(*) AS days
FROM g GROUP BY o_custkey, grp
HAVING COUNT(*) >= 2
ORDER BY days DESC;
```

Subtracting a row number from consecutive dates gives the same value for every date in a run. Grouping by that value finds each streak.

**4. A SQL function you can reuse, governed in Unity Catalog:**

```sql
CREATE OR REPLACE FUNCTION workspace.default.fare_bucket(distance DOUBLE)
RETURNS STRING
RETURN CASE WHEN distance < 2 THEN 'short' WHEN distance <= 10 THEN 'medium' ELSE 'long' END;

SELECT workspace.default.fare_bucket(trip_distance) AS bucket, COUNT(*) FROM samples.nyctaxi.trips GROUP BY ALL;
```

SQL UDFs are inlined into the plan, so they stay fast, unlike Python UDFs.

## Views vs. tables vs. materialized views

| Object | Stores data? | Freshness | Use for |
|---|---|---|---|
| **View** | No: a saved query, run each time | Always current | Simple reusable logic, column subsets, security layers |
| **Table** | Yes | As of the last write | Pipeline outputs, anything expensive to compute |
| **Materialized view** | Yes, refreshed by Databricks, incrementally when possible | As of the last refresh | Expensive aggregates for dashboards |
| **Temp view** | No, session-only | Current | Scratch work in one notebook |

## Exercise 1

Rewrite the PySpark "top 3 orders per customer" from the last lesson in SQL with `QUALIFY`. Then compare `EXPLAIN` of the SQL version with `.explain()` of the PySpark version.

<details><summary>Solution</summary>

```sql
EXPLAIN FORMATTED
SELECT o_custkey, o_orderkey, o_totalprice,
       ROW_NUMBER() OVER (PARTITION BY o_custkey ORDER BY o_totalprice DESC) AS rn
FROM samples.tpch.orders
QUALIFY rn <= 3;
```

The physical plans should be essentially identical: same scan, same exchange (hash-partitioned by `o_custkey`), same window, same filter. This is your evidence for the interview answer "SQL and DataFrames perform the same".
</details>

## Exercise 2

For each order priority, find the share of 1997 revenue it represents, as a percentage of the total. Use a window over an aggregate.

<details><summary>Solution</summary>

```sql
SELECT o_orderpriority,
       SUM(o_totalprice) AS revenue,
       ROUND(100 * SUM(o_totalprice) / SUM(SUM(o_totalprice)) OVER (), 2) AS pct
FROM samples.tpch.orders
WHERE o_orderdate >= DATE'1997-01-01' AND o_orderdate < DATE'1998-01-01'
GROUP BY o_orderpriority
ORDER BY revenue DESC;
```

`SUM(SUM(x)) OVER ()` is a window over the grouped result: the inner `SUM` is the group's revenue, and the outer windowed `SUM` adds up all groups.
</details>

> **On the job:** Many teams have a rule: "transformations in SQL, orchestration and glue in Python". Others are PySpark-first. Be fluent in both, and match the codebase you join. Consistency beats your personal preference.

> **Common mistake:** Building SQL with f-strings: `spark.sql(f"SELECT * FROM t WHERE name = '{name}'")`. A name like `O'Brien` breaks it, and user input can inject SQL. Use `args=` parameters, and `IDENTIFIER()` for table names.

```quiz
Q: Which clause filters on the result of a window function without a subquery?
- [ ] WHERE
- [ ] HAVING
- [x] QUALIFY
- [ ] FILTER
> QUALIFY runs after window functions. WHERE runs before grouping, HAVING after aggregation.

Q: Is a query written in Spark SQL faster than the same logic in the PySpark DataFrame API?
- [ ] Yes, SQL is compiled and Python is interpreted
- [ ] No, PySpark is faster because it skips parsing
- [x] No: both compile to the same optimized plan
> Both go through Catalyst and produce the same physical plan. Python UDFs are the exception, because they run outside the engine.

Q: Why is `WHERE o_orderdate >= '1997-01-01' AND o_orderdate < '1998-01-01'` usually better than `WHERE YEAR(o_orderdate) = 1997`?
- [ ] It returns different rows
- [x] File min/max statistics can be used to skip files with a range on the raw column
- [ ] YEAR() isn't supported
> Wrapping the column in a function hides it from data-skipping statistics.

Q: A temp view created in your notebook: who can query it?
- [x] Only your current session
- [ ] Anyone with access to the schema
- [ ] Jobs that run your notebook later
> Temp views are session-scoped. Create a UC view or table to share logic.
```

## Checklist
- [ ] Register a temp view and query it with `spark.sql` using named parameters
- [ ] Rewrite a nested query as a chain of CTEs
- [ ] Rewrite the top-3-orders query in SQL with `QUALIFY`
- [ ] Build a date spine with `sequence` + `explode` and a LEFT JOIN
- [ ] Solve the gaps-and-islands streak query and explain why it works
- [ ] Create a SQL UDF in `workspace.default` and use it
