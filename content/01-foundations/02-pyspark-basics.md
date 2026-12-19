---
id: p1-pyspark-1
title: PySpark DataFrames I: transformations, actions and lazy evaluation
week: 1
minutes: 120
type: lesson
workspace: Workspace=/browse
---
A **DataFrame** is a distributed table with a **schema**: named, typed columns. You describe *what* result you want, and Spark's optimizer (**Catalyst**) decides *how* to compute it across the cluster. This lesson covers the core API you'll write every day on the job.

## The two kinds of operations

- **Transformations** return a new DataFrame and are **lazy**: nothing runs yet. Spark only records the step in a **logical plan**.
  - Examples: `select`, `filter`/`where`, `withColumn`, `withColumns`, `drop`, `distinct`, `dropDuplicates`, `join`, `groupBy().agg()`, `orderBy`, `union`, `limit`.
- **Actions** need a result, so they make Spark optimize the plan and run one or more **jobs**.
  - Examples: `count`, `show`, `display`, `collect`, `take`, `first`, `toPandas`, `write…save/saveAsTable`.

Try it. Add transformations to the plan, then trigger an action and watch Catalyst optimize it:

```viz
lazy-eval
```

Laziness lets Spark see your whole pipeline before running anything, so it can:
- **push filters down** into the file scan, so whole files get skipped
- **prune columns**, reading only the columns you use (Parquet and Delta are columnar)
- **collapse** consecutive `withColumn`/`select` steps into one projection
- **reorder joins** and pick join strategies

```mermaid
flowchart LR
  A["Your code (DataFrame / SQL)"] --> B["Unresolved logical plan"]
  B -->|"analysis: check tables, columns, types in Unity Catalog"| C["Logical plan"]
  C -->|"optimization: pushdown, pruning, constant folding"| D["Optimized logical plan"]
  D -->|"physical planning: join strategies, Photon operators"| E["Physical plan"]
  E -->|"action triggers execution"| F["Jobs → stages → tasks"]
```

> **Note:** On **serverless** compute (what Free Edition uses), notebooks talk to Spark through **Spark Connect**. Your DataFrame code is sent to a remote Spark server. Consequences:
> - `spark.sparkContext` and RDD APIs aren't available. Use the DataFrame API.
> - Some errors, like a misspelled column, surface only when an action runs, not on the line where you made the mistake.
> - `cache()`/`persist()` aren't supported on serverless.

## Columns, expressions and the functions module

```python
from pyspark.sql import functions as F
from pyspark.sql import types as T

trips = spark.table("samples.nyctaxi.trips")
trips.printSchema()          # names + types: always look before you code
trips.columns                # a plain Python list of names
```

Three equivalent ways to refer to a column:

```python
trips.select("fare_amount")              # string: simplest
trips.select(F.col("fare_amount"))       # Column object: needed for expressions
trips.select(trips.fare_amount)          # attribute: breaks on names with spaces, avoid
```

`F.col("x") * 2`, `F.col("x") > 0` and `F.lower("name")` are **Column expressions**. Nothing is computed until an action runs. Expressions you'll use constantly:

| Need | Code |
|---|---|
| Rename | `F.col("a").alias("b")` or `.withColumnRenamed("a", "b")` |
| Literal value | `F.lit(0)`, `F.lit("unknown")` |
| Cast | `F.col("x").cast("int")`, `.cast("decimal(10,2)")`, `.cast("date")` |
| If / else | `F.when(cond, v).when(cond2, v2).otherwise(v3)` |
| Null-safe default | `F.coalesce("a", "b", F.lit(0))` |
| Null checks | `F.col("x").isNull()`, `.isNotNull()` |
| Membership | `F.col("zip").isin("10001", "10002")` |
| Strings | `F.trim`, `F.upper`, `F.regexp_replace`, `F.split`, `F.concat_ws` |
| Dates | `F.to_date`, `F.date_trunc`, `F.datediff`, `F.year`, `F.hour` |
| Combine conditions | `(cond1) & (cond2)`, `(cond1) | (cond2)`, `~cond` (parentheses required!) |

## Build a cleaned trips DataFrame

Create a notebook `01-pyspark-basics` in your portfolio folder and run:

```python
from pyspark.sql import functions as F

trips = spark.table("samples.nyctaxi.trips")

clean = (
    trips
    .filter(F.col("fare_amount") > 0)
    .withColumn(
        "trip_minutes",
        (F.unix_timestamp("tpep_dropoff_datetime") - F.unix_timestamp("tpep_pickup_datetime")) / 60,
    )
    .withColumn("pickup_hour", F.hour("tpep_pickup_datetime"))
    .filter(F.col("trip_minutes").between(1, 180))
    .select("pickup_hour", "pickup_zip", "dropoff_zip", "trip_distance", "fare_amount", "trip_minutes")
)

# Nothing has executed yet. display() is the action:
display(clean.limit(20))
```

Now look at the plan Spark built:

```python
clean.explain()               # physical plan
clean.explain("formatted")    # more readable, section by section
```

Read the plan **from the bottom up**:
- Find the **scan** of the table. Look for `PushedFilters` / data filters: your `fare_amount > 0` was pushed into the read.
- Find the **filter** with both of your conditions combined into one.
- Find the **project** that keeps only six columns.

On serverless, operator names start with `Photon…` (e.g. `PhotonScan`, `PhotonFilter`, `PhotonProject`). That means the fast engine is running your code.

## Nulls, division and ANSI mode

Serverless compute and recent Databricks runtimes run with **ANSI SQL mode on**. Invalid operations **raise errors** instead of silently returning `null`:

- Dividing by zero raises `DIVIDE_BY_ZERO`. It never returns infinity.
- Casting a bad string (`"abc"` to int) raises `CAST_INVALID_INPUT`.
- Arithmetic overflow raises an error.

That's good: bad data fails loudly. But you must guard on purpose:

```python
df = clean.withColumn(
    "fare_per_mile",
    F.when(F.col("trip_distance") > 0, F.col("fare_amount") / F.col("trip_distance")),   # guard
)
# or, the "try_" functions return NULL instead of failing:
df = clean.withColumn("fare_per_mile", F.try_divide("fare_amount", "trip_distance"))
raw = spark.createDataFrame([("12",), ("abc",)], "v string")
display(raw.select(F.expr("try_cast(v AS INT)").alias("v_int")))   # "abc" -> NULL instead of an error
```

Nulls follow **three-valued logic**: `NULL = NULL` is `NULL` (not true), and a `filter` only keeps rows where the condition is `true`. So `filter(F.col("x") != 5)` **also drops rows where x is null**. To keep them, write `filter(~F.col("x").eqNullSafe(5))` or add `| F.col("x").isNull()`.

## Exercise 1: fare per mile

Add a `fare_per_mile` column, rounded to 2 decimals. Trips with `trip_distance = 0` must get `null`, not an error. Then show the 20 highest values. Are they plausible?

<details><summary>Solution</summary>

```python
with_fpm = clean.withColumn(
    "fare_per_mile",
    F.round(F.try_divide("fare_amount", "trip_distance"), 2),
)
display(with_fpm.orderBy(F.desc_nulls_last("fare_per_mile")).limit(20))
```

The top rows have tiny distances like 0.01 miles, which are almost certainly GPS errors. In real cleaning you'd also filter `trip_distance >= 0.1`. Looking at extremes is how you find data-quality rules.
</details>

## Exercise 2: categorize trips

Add a `trip_type` column: `"short"` under 2 miles, `"medium"` up to 10, `"long"` above. Then count trips and average fare per type.

<details><summary>Solution</summary>

```python
typed = clean.withColumn(
    "trip_type",
    F.when(F.col("trip_distance") < 2, "short")
     .when(F.col("trip_distance") <= 10, "medium")
     .otherwise("long"),
)
display(typed.groupBy("trip_type").agg(F.count("*").alias("trips"), F.round(F.avg("fare_amount"), 2).alias("avg_fare")))
```
</details>

## Writing results

A DataFrame lives only in your session. To keep it, save it as a **table** in Unity Catalog:

```python
(clean.write
      .mode("overwrite")          # or "append"; "error" (default) fails if the table exists
      .saveAsTable("workspace.default.clean_trips"))

spark.table("workspace.default.clean_trips").count()
```

| Mode | Behaviour |
|---|---|
| `error` / `errorifexists` | Fail if the table exists (the default) |
| `append` | Add rows |
| `overwrite` | Replace all rows (a new Delta version, so the old data is still time-travelable) |
| `ignore` | Do nothing if the table exists |

## Habits that separate juniors from seniors

- **Prefer built-in functions** over Python UDFs. Built-ins run inside the engine (and in Photon). A Python UDF ships every row to a Python process and back, often 10–100× slower. Reach for a UDF only when no built-in exists.
- **Never `collect()` or `toPandas()` big data.** Aggregate or `limit` first.
- **Chain transformations in parentheses**, one step per line. It reads top to bottom like a recipe and diffs cleanly in Git.
- **Don't loop `withColumn` hundreds of times.** Each call adds a plan node. Use `withColumns({...})` or one `select` with a list comprehension.
- **Check the schema and a sample before and after every step.** `printSchema()`, `display(df.limit(10))` and `df.summary()` catch most bugs early.

> **On the job:** Most of your PySpark code will be cleaning and conforming: casting strings to real types, trimming, renaming to `snake_case`, handling nulls, deduplicating, and deriving columns like `order_date` from timestamps. Get fast at `select` + `F.when` + `cast` and you'll handle the bulk of tickets.

> **Common mistake:** Writing `df.filter(F.col("a") > 1 & F.col("b") < 5)` without parentheses. Python's `&` binds tighter than `>`, so you get a confusing error. Always write `(F.col("a") > 1) & (F.col("b") < 5)`.

```quiz
Q: You write `df2 = df.filter(...).withColumn(...)`. How much data has Spark read?
- [x] None: transformations only build a plan
- [ ] Only the rows that pass the filter
- [ ] All of it, into executor memory
- [ ] The first 1000 rows, to infer the schema
> Transformations are lazy. Spark only reads data when an action (count, display, write…) needs a result.

Q: Which of these are actions? (choose all that apply)
- [x] `df.count()`
- [ ] `df.groupBy("zip").agg(F.sum("fare"))`
- [x] `df.write.saveAsTable("t")`
- [x] `display(df)`
- [ ] `df.select("a", "b")`
> `groupBy().agg()` and `select` return new DataFrames (lazy). Counting, displaying and writing need real results.

Q: Under ANSI mode, what does `F.col("fare") / F.col("distance")` do when distance is 0?
- [ ] Returns infinity
- [ ] Returns null
- [x] Raises a DIVIDE_BY_ZERO error
- [ ] Returns 0
> Use `F.when(distance > 0, ...)` or `F.try_divide` to get null instead.

Q: `df.filter(F.col("status") != "cancelled")`: what happens to rows where status is NULL?
- [ ] They're kept
- [x] They're dropped, because `NULL != 'cancelled'` evaluates to NULL, not true
- [ ] The query errors
> Three-valued logic. Filters keep only rows where the condition is true. Use `eqNullSafe` or an explicit `isNull()` to keep them.

Q: Why prefer `F.upper("name")` over a Python UDF that calls `.upper()`?
- [ ] UDFs can't return strings
- [x] Built-ins run inside the JVM/Photon engine; UDFs serialize every row to Python and back
- [ ] There's no difference on serverless
> Built-in functions are optimized and vectorized. Python UDFs are a last resort.
```

## Checklist
- [ ] Build the `clean` DataFrame and display it
- [ ] Read `explain()` and find the filter and projection in the plan
- [ ] Add a `fare_per_mile` column that handles zero distance
- [ ] Categorize trips with `F.when` and aggregate by category
- [ ] Save a DataFrame as a table and read it back
- [ ] In your notes, list three transformations and three actions
