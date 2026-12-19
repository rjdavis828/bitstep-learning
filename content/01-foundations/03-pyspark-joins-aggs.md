---
id: p1-pyspark-2
title: PySpark DataFrames II: joins, aggregations and window functions
week: 1
minutes: 150
type: lesson
---
Joins, aggregations and window functions make up most real transformation code, and most SQL/PySpark interview questions. This lesson uses the TPC-H sample data, a classic orders/customers/nations schema.

```mermaid
erDiagram
  NATION ||--o{ CUSTOMER : "n_nationkey = c_nationkey"
  CUSTOMER ||--o{ ORDERS : "c_custkey = o_custkey"
  ORDERS ||--|{ LINEITEM : "o_orderkey = l_orderkey"
  NATION {
    bigint n_nationkey
    string n_name
  }
  CUSTOMER {
    bigint c_custkey
    string c_name
    bigint c_nationkey
    string c_mktsegment
  }
  ORDERS {
    bigint o_orderkey
    bigint o_custkey
    decimal o_totalprice
    date o_orderdate
    string o_orderstatus
  }
```

## Joins

```python
from pyspark.sql import functions as F
from pyspark.sql.window import Window

orders    = spark.table("samples.tpch.orders")
customers = spark.table("samples.tpch.customer")
nations   = spark.table("samples.tpch.nation")

cust = customers.join(nations, customers.c_nationkey == nations.n_nationkey, "left")

revenue_by_nation = (
    orders.join(cust, orders.o_custkey == cust.c_custkey, "inner")
    .groupBy("n_name")
    .agg(
        F.round(F.sum("o_totalprice"), 0).alias("revenue"),
        F.countDistinct("o_custkey").alias("customers"),
        F.count("*").alias("orders"),
    )
    .orderBy(F.desc("revenue"))
)
display(revenue_by_nation)
```

| Join type | Keeps | Typical use |
|---|---|---|
| `inner` | Rows with a match on both sides | Enrich facts with dimension attributes |
| `left` | All left rows; right columns are null when no match | "Keep every order even if the customer is unknown" |
| `right` | Mirror of left | Rarely used: swap sides and use left |
| `full` | Everything from both sides | Reconciliation: compare two systems |
| `left_semi` | Left rows **that have** a match (left columns only) | "Customers who ordered", like `WHERE EXISTS` |
| `left_anti` | Left rows **with no** match | "Customers who never ordered", orphan checks, "new rows not yet loaded" |
| `cross` | Every combination | Date spines × entities. Dangerous on big data |

Semi and anti joins are underused and great in interviews. For example, orders whose customer doesn't exist (an orphan check you'll write on the job):

```python
orphans = orders.join(customers, orders.o_custkey == customers.c_custkey, "left_anti")
print(orphans.count())   # should be 0 in clean data
```

### Join pitfalls you will hit

1. **Fan-out from duplicate keys.** If the right side has 2 rows for a key, every matching left row is duplicated. Before joining, check the key is unique: `df.groupBy("key").count().filter("count > 1")`. A sum that suddenly doubled usually means a fan-out join.
2. **Null keys never match.** `NULL = NULL` isn't true, so rows with null keys drop out of inner joins. Use `eqNullSafe` (SQL `<=>`) only if you really mean "null matches null".
3. **Ambiguous columns.** Joining with `df1.id == df2.id` keeps **both** `id` columns. Either join on a name, `df1.join(df2, "id")` (one `id` column, equality only), or alias the DataFrames: `a = df1.alias("a")`, then `F.col("a.id")`.
4. **Type mismatches.** Joining a string key to a bigint key casts implicitly, and can silently fail to match `"007"` with `7`. Cast explicitly.

## Shuffles and broadcast joins

To join or group, Spark needs rows with the same key on the same executor. Moving them there is a **shuffle**: every executor writes its rows bucketed by key, and every other executor reads the buckets it needs over the network. Shuffles are usually the most expensive part of a query.

When one side is small, Spark can instead **broadcast** it: send a full copy of the small table to every executor, so the big table never moves. Compare the two:

```viz
shuffle-join
```

```python
# nation has 25 rows, a perfect broadcast candidate
cust_b = customers.join(F.broadcast(nations), customers.c_nationkey == nations.n_nationkey)
cust_b.explain()      # look for BroadcastHashJoin (or PhotonBroadcastHashJoin)

# A big-to-big join shuffles both sides
big = orders.join(customers, orders.o_custkey == customers.c_custkey)
big.explain()         # look for SortMergeJoin/ShuffledHashJoin and Exchange hashpartitioning
```

In the plan:
- **`Exchange`** (`PhotonShuffleExchangeSink/Source` on serverless) means a shuffle.
- **`BroadcastExchange`** means a small side is being copied to every executor.

Spark broadcasts automatically when it estimates a side is under a size threshold. **Adaptive Query Execution (AQE)**, on by default, re-plans at runtime using real sizes: it can turn a sort-merge join into a broadcast join, merge tiny shuffle partitions, and split skewed ones.

> **Common mistake:** Broadcasting something that isn't small. Every executor gets a full copy, plus the driver collects it first. Broadcasting a 5 GB table causes out-of-memory errors. The `F.broadcast` hint is for tables in the tens of MB, not "smaller than the other side". On serverless you can't change the automatic threshold, which is one more reason to let AQE decide.

## Aggregations

```python
stats = orders.groupBy("o_orderstatus").agg(
    F.count("*").alias("n"),                         # counts rows, including nulls
    F.count("o_comment").alias("with_comment"),       # count(col) skips nulls!
    F.countDistinct("o_custkey").alias("customers"),  # exact, expensive at scale
    F.approx_count_distinct("o_custkey").alias("customers_approx"),  # HyperLogLog, ~2% error, much cheaper
    F.sum("o_totalprice").alias("revenue"),
    F.avg("o_totalprice").alias("aov"),
    F.min("o_orderdate").alias("first"), F.max("o_orderdate").alias("last"),
    F.collect_set("o_orderpriority").alias("priorities"),   # array of distinct values
)
display(stats)
```

Conditional aggregation, very common in reporting:

```python
display(orders.groupBy(F.year("o_orderdate").alias("yr")).agg(
    F.count_if(F.col("o_orderstatus") == "F").alias("fulfilled"),
    F.sum(F.when(F.col("o_orderpriority") == "1-URGENT", F.col("o_totalprice"))).alias("urgent_revenue"),
))
```

## Window functions

A window function computes a value **for each row** using a group of related rows, **without collapsing them** the way `groupBy` does. A window has three parts:

- `partitionBy`: which rows belong together, like a `groupBy` that keeps the rows.
- `orderBy`: the order within the partition.
- the **frame** (`rowsBetween` / `rangeBetween`): which rows around the current one to include.

**Top 3 orders per customer:**

```python
w = Window.partitionBy("o_custkey").orderBy(F.desc("o_totalprice"))

top3 = (
    orders
    .withColumn("rn", F.row_number().over(w))
    .filter(F.col("rn") <= 3)
    .select("o_custkey", "o_orderkey", "o_totalprice", "rn")
)
display(top3.orderBy("o_custkey", "rn"))
```

| Function | Ties (100, 100, 90) get | Use for |
|---|---|---|
| `row_number()` | 1, 2, 3 | Dedup: "keep exactly one row per key" |
| `rank()` | 1, 1, 3 | Competition ranking with gaps |
| `dense_rank()` | 1, 1, 2 | "Top N distinct values" |
| `lag(col, n)` / `lead(col, n)` | Previous / next row's value | Period-over-period change, gaps between events |
| `sum().over(w)` with a frame | Running totals, moving averages | Cumulative revenue, 7-day average |
| `first()` / `last()` | First/last value in the frame | Latest status per key |

**Running total and 3-order moving average per customer:**

```python
w_run = Window.partitionBy("o_custkey").orderBy("o_orderdate").rowsBetween(Window.unboundedPreceding, Window.currentRow)
w_ma  = Window.partitionBy("o_custkey").orderBy("o_orderdate").rowsBetween(-2, 0)

display(orders.select(
    "o_custkey", "o_orderdate", "o_totalprice",
    F.sum("o_totalprice").over(w_run).alias("running_total"),
    F.round(F.avg("o_totalprice").over(w_ma), 2).alias("moving_avg_3"),
).orderBy("o_custkey", "o_orderdate"))
```

> **Note:** If you give a window an `orderBy` but no explicit frame, the default frame is **"unbounded preceding to current row"** with `RANGE` semantics. Rows with tied order values are included together, which surprises people computing running totals on dates with duplicates. Specify `rowsBetween` when it matters.

### The deduplication pattern

You'll write this on the job weekly. Keep the latest version of each record:

```python
latest = (
    df.withColumn("rn", F.row_number().over(Window.partitionBy("id").orderBy(F.desc("updated_at"))))
      .filter("rn = 1")
      .drop("rn")
)
```

`dropDuplicates(["id"])` also removes duplicates, but **which** row survives is not guaranteed. Use `row_number` when you need "latest wins".

## Exercise 1: month-over-month change

Compute monthly revenue and the % change from the previous month, using `lag()`.

<details><summary>Solution</summary>

```python
monthly = (
    orders
    .groupBy(F.date_trunc("month", "o_orderdate").cast("date").alias("month"))
    .agg(F.sum("o_totalprice").alias("revenue"))
)
w = Window.orderBy("month")   # no partitionBy: fine here (~80 rows), but it moves all data to one partition
mom = (
    monthly
    .withColumn("prev", F.lag("revenue").over(w))
    .withColumn("pct_change", F.round((F.col("revenue") - F.col("prev")) / F.col("prev") * 100, 2))
    .orderBy("month")
)
display(mom)
```

The first month has `prev = null`, so `pct_change` is null too. That's correct. And a window with no `partitionBy` puts every row in one partition on one executor: fine for 80 rows, a disaster for 80 million.
</details>

## Exercise 2: customers who ordered in 1995 but not in 1996

Use semi/anti joins, not `collect()` and Python sets.

<details><summary>Solution</summary>

```python
o95 = orders.filter(F.year("o_orderdate") == 1995).select("o_custkey").distinct()
o96 = orders.filter(F.year("o_orderdate") == 1996).select("o_custkey").distinct()
churned = o95.join(o96, "o_custkey", "left_anti")
print(churned.count())
```
</details>

## Exercise 3: each customer's share of their nation's revenue

Hint: aggregate revenue per customer, then use `sum().over(Window.partitionBy("n_name"))`, with no `orderBy`.

<details><summary>Solution</summary>

```python
per_cust = (orders.join(cust, orders.o_custkey == cust.c_custkey)
            .groupBy("n_name", "c_custkey").agg(F.sum("o_totalprice").alias("rev")))
share = per_cust.withColumn("pct_of_nation",
            F.round(F.col("rev") / F.sum("rev").over(Window.partitionBy("n_name")) * 100, 3))
display(share.orderBy(F.desc("pct_of_nation")).limit(20))
```

With no `orderBy`, the frame is the whole partition, so `sum().over(...)` is the nation total on every row.
</details>

> **On the job:** Before any join on a new dataset, check three things: (1) is the join key unique on the side that should be unique? (2) how many rows fail to match (left anti)? (3) do the key types match? Put these counts in your PR description. Reviewers love it, and it catches most data bugs.

```quiz
Q: You join `orders` (1M rows) to `customers` and get 1.3M rows back. What's the most likely cause?
- [ ] An inner join drops rows, so the count can't go up
- [x] The customers side has duplicate keys, causing fan-out
- [ ] Broadcast joins duplicate rows
- [ ] Null keys matched each other
> Each duplicate customer row duplicates every matching order. Check key uniqueness before joining.

Q: Which join returns "customers who have never placed an order", with only customer columns?
- [ ] left
- [ ] left_semi
- [x] left_anti
- [ ] full
> Anti join keeps left rows with no match. Semi join keeps left rows that do match.

Q: Ties in the ranked column are (100, 100, 90). What does `dense_rank()` return?
- [ ] 1, 2, 3
- [ ] 1, 1, 3
- [x] 1, 1, 2
> `row_number` = 1,2,3 · `rank` = 1,1,3 · `dense_rank` = 1,1,2.

Q: When is a broadcast join a bad idea?
- [ ] When the small side has fewer than 1000 rows
- [x] When the "small" side is several GB
- [ ] When joining on a string column
- [ ] When AQE is enabled
> Every executor gets a full copy of the broadcast side, so large broadcasts cause memory errors.

Q: What does `F.count("col")` count?
- [ ] All rows
- [x] Rows where `col` is not null
- [ ] Distinct values of `col`
> `count("*")` counts rows; `count(col)` skips nulls. A classic interview trap.
```

## Checklist
- [ ] Compute revenue by nation with a join and `groupBy`
- [ ] Run an orphan check with a `left_anti` join
- [ ] Find each customer's top 3 orders with `row_number()`
- [ ] Compute a running total and a moving average with window frames
- [ ] Compute month-over-month revenue change with `lag()`
- [ ] Find an `Exchange` (shuffle) and a broadcast join in an `explain()` plan
