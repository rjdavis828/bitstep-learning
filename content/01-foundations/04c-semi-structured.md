---
id: p1-semi-structured
title: Semi-structured data: JSON, structs, arrays and VARIANT
week: 2
minutes: 90
type: lesson
---
APIs, event trackers, webhooks, Kafka and NoSQL exports all produce **nested** data: objects inside objects, and lists of items. Flattening it into clean tables is a core data engineering skill, and a favourite take-home assignment.

## The three nested types

| Type | Example value | Access |
|---|---|---|
| `STRUCT<a: INT, b: STRING>` | `{"a": 1, "b": "x"}`: fixed fields | `col.a`, `col["a"]` |
| `ARRAY<T>` | `[1, 2, 3]`: ordered list, same type | `col[0]`, `explode(col)`, `size(col)` |
| `MAP<K, V>` | `{"color": "red", "size": "M"}`: arbitrary keys | `col["color"]`, `map_keys(col)` |

Plus **`VARIANT`**: a single column that can hold *any* JSON-like value efficiently, without declaring a schema up front.

## Sample data: e-commerce events

```python
events = [
  '{"event_id":"e1","ts":"2026-03-01T10:00:00Z","user":{"id":"u1","country":"US"},"type":"purchase","items":[{"sku":"A-1","qty":2,"price":9.99},{"sku":"B-7","qty":1,"price":24.00}],"props":{"coupon":"SPRING10"}}',
  '{"event_id":"e2","ts":"2026-03-01T10:05:00Z","user":{"id":"u2","country":"DE"},"type":"page_view","items":[],"props":{"page":"/home"}}',
  '{"event_id":"e3","ts":"2026-03-01T10:07:30Z","user":{"id":"u1","country":"US"},"type":"purchase","items":[{"sku":"C-3","qty":5,"price":3.50}],"props":{}}',
  '{"event_id":"e4","ts":"2026-03-01T10:09:00Z","user":{"id":"u3"},"type":"purchase","items":[{"sku":"A-1","qty":1,"price":9.99}],"props":{"coupon":"VIP","referrer":"newsletter"}}',
]
dbutils.fs.put("/Volumes/workspace/learn/files/events/events.json", "\n".join(events), overwrite=True)

ev = spark.read.json("/Volumes/workspace/learn/files/events/events.json")
ev.printSchema()
display(ev)
```

(This uses the `workspace.learn.files` volume from the previous lesson.) Look at the inferred schema:
- `user` is a **struct**.
- `items` is an **array of structs**.
- `props` became a struct whose fields are the **union of every key seen** (`coupon`, `page`, `referrer`).

Inferring a struct for open-ended keys like `props` is fragile: a new key tomorrow changes the schema. That's what `MAP` and `VARIANT` are for.

## Flattening: dot notation and explode

```python
from pyspark.sql import functions as F

flat = ev.select(
    "event_id",
    F.to_timestamp("ts").alias("event_ts"),
    F.col("user.id").alias("user_id"),
    F.col("user.country").alias("country"),        # missing in e4 -> NULL
    "type",
    F.size("items").alias("n_items"),
)
display(flat)

# One row per item: explode turns each array element into its own row
lines = (ev.filter("type = 'purchase'")
           .select("event_id", F.col("user.id").alias("user_id"), F.explode("items").alias("item"))
           .select("event_id", "user_id", "item.sku", "item.qty", "item.price",
                   (F.col("item.qty") * F.col("item.price")).cast("decimal(10,2)").alias("line_total")))
display(lines)
```

```mermaid
flowchart LR
  A["e1: items = [A-1, B-7]"] -->|explode| B["e1 · A-1"]
  A -->|explode| C["e1 · B-7"]
  D["e2: items = []"] -.->|"explode: row disappears"| X["(no rows)"]
  D -->|"explode_outer"| Y["e2 · NULL"]
```

> **Common mistake:** `explode` **drops rows whose array is empty or null**. Event e2 vanished above. If you need to keep every parent row (for example, to count page views alongside purchases), use `explode_outer`. Also watch for **row multiplication**: exploding two different arrays in one query gives a cross product.

`posexplode` also returns each element's position, useful for "first item in the cart".

## Parsing JSON strings: from_json and the `:` operator

Often JSON arrives as a **string column**: a Kafka value, an API response stored as text, or a CSV column holding JSON.

```python
raw = spark.read.text("/Volumes/workspace/learn/files/events/events.json").withColumnRenamed("value", "json")

schema = "event_id STRING, ts STRING, user STRUCT<id: STRING, country: STRING>, type STRING, items ARRAY<STRUCT<sku: STRING, qty: INT, price: DECIMAL(10,2)>>, props MAP<STRING, STRING>"
parsed = raw.select(F.from_json("json", schema).alias("e")).select("e.*")
display(parsed.select("event_id", "props", F.col("props")["coupon"].alias("coupon")))
```

Declaring `props` as `MAP<STRING, STRING>` means new keys never change the schema.

In SQL, Databricks lets you reach into JSON **strings** directly with `:`:

```sql
SELECT value:event_id AS event_id,
       value:user.country AS country,
       value:items[0].sku AS first_sku,
       value:items[0].price::DECIMAL(10,2) AS first_price   -- :: casts
FROM text.`/Volumes/workspace/learn/files/events/events.json`;
```

This is convenient for exploration, but it re-parses the string on every query. For tables you query a lot, parse once into typed columns or VARIANT.

## VARIANT: flexible and fast

`VARIANT` stores semi-structured data in an efficient binary encoding. You get the flexibility of a JSON string with much faster queries, and you don't need to declare a schema:

```sql
CREATE OR REPLACE TABLE workspace.learn.events_variant AS
SELECT parse_json(value) AS v
FROM text.`/Volumes/workspace/learn/files/events/events.json`;

SELECT v:event_id::STRING        AS event_id,
       v:user.country::STRING    AS country,
       v:props.coupon::STRING    AS coupon,
       variant_get(v, '$.items[0].qty', 'INT') AS first_qty,
       schema_of_variant(v)      AS inferred_schema
FROM workspace.learn.events_variant;
```

| Store nested data as… | When |
|---|---|
| Typed `STRUCT`/`ARRAY` columns | The schema is known and stable, and it's queried heavily (silver/gold) |
| `MAP<STRING, STRING>` | Open-ended key/value attributes of one type |
| `VARIANT` | Schema varies or evolves often: raw events, API payloads (bronze), sparse attributes |
| JSON `STRING` | Only as the raw landing format, or for compatibility with other tools |

## Working with arrays without exploding

Higher-order functions transform arrays in place, without exploding and re-grouping (which costs a shuffle):

```sql
SELECT event_id,
       transform(items, i -> i.sku)                          AS skus,
       aggregate(items, 0D, (acc, i) -> acc + i.qty * i.price)  AS order_total,   -- start value's type must match the lambda's (DOUBLE here)
       filter(items, i -> i.qty >= 2)                        AS multi_qty_items,
       exists(items, i -> i.sku = 'A-1')                     AS bought_a1,
       array_contains(transform(items, i -> i.sku), 'C-3')   AS bought_c3
FROM json.`/Volumes/workspace/learn/files/events/events.json`;
```

And the reverse direction, building nested data from rows, comes up when you produce API payloads or one document per customer:

```sql
SELECT o_custkey,
       collect_list(named_struct('order', o_orderkey, 'total', o_totalprice)) AS orders,
       to_json(named_struct('ids', collect_list(o_orderkey))) AS order_ids_json   -- {"ids":[...]}
FROM samples.tpch.orders
WHERE o_custkey < 5
GROUP BY o_custkey;
```

## Exercise

From the events file, build `user_daily` with one row per user per day: `user_id`, `event_date`, `purchases` (number of purchase events), `revenue` (sum of qty × price over all purchased items) and `coupons_used` (array of distinct coupons). Users with only page views should still appear, with `purchases = 0` and `revenue = 0`.

<details><summary>Solution</summary>

```sql
WITH e AS (
  SELECT parse_json(value) AS v FROM text.`/Volumes/workspace/learn/files/events/events.json`
),
typed AS (
  SELECT v:user.id::STRING AS user_id,
         to_date(v:ts::TIMESTAMP) AS event_date,
         v:type::STRING AS type,
         v:props.coupon::STRING AS coupon,
         from_json(to_json(v:items), 'ARRAY<STRUCT<sku: STRING, qty: INT, price: DECIMAL(10,2)>>') AS items
  FROM e
)
SELECT user_id, event_date,
       COUNT_IF(type = 'purchase') AS purchases,
       COALESCE(SUM(aggregate(items, CAST(0 AS DECIMAL(12,2)), (a, i) -> CAST(a + i.qty * i.price AS DECIMAL(12,2)))), 0) AS revenue,
       array_distinct(collect_list(coupon)) AS coupons_used     -- collect_list skips NULLs
FROM typed
GROUP BY ALL
ORDER BY user_id;
```

The aggregate over the array avoids exploding entirely, and `COUNT_IF` and `COALESCE` keep page-view-only users at zero.
</details>

> **On the job:** For API and event sources, a robust pattern is: land the raw payload as `VARIANT` (or a string) in bronze, so nothing is ever lost when the source adds fields; then extract the fields you need into typed silver columns. When the source changes, bronze still has everything, and you just re-derive silver.

```quiz
Q: You `explode` an `items` array, and events with empty carts disappear from the result. What should you use to keep them?
- [ ] posexplode
- [x] explode_outer
- [ ] flatten
- [ ] inline
> explode drops rows with empty or null arrays; explode_outer keeps them with NULL.

Q: Product attributes arrive as arbitrary key/value pairs that change weekly. Which column type is the best fit?
- [ ] A STRUCT with every possible key
- [x] MAP<STRING, STRING> or VARIANT
- [ ] One column per key
- [ ] ARRAY<STRING>
> Open-ended keys don't belong in a fixed struct. MAP (single value type) or VARIANT (any shape) absorb new keys without schema changes.

Q: What's the benefit of `aggregate(items, 0D, (acc, i) -> acc + i.qty * i.price)` over exploding and re-grouping?
- [x] It computes per-row without a shuffle
- [ ] It's the only way to sum an array
- [ ] It works on strings
> Higher-order functions operate inside each row. explode + groupBy needs a shuffle to bring the rows back together.

Q: In Databricks SQL, what does `v:user.country::STRING` do on a VARIANT column?
- [x] Extracts the nested field and casts it to STRING
- [ ] Creates a new column called user.country
- [ ] Fails: VARIANT must be parsed with from_json first
> `:` navigates the path; `::` casts the result.
```

## Checklist
- [ ] Generate the events file and inspect the inferred nested schema
- [ ] Flatten structs with dot notation and explode the items array
- [ ] Show the difference between `explode` and `explode_outer`
- [ ] Parse JSON strings with `from_json` using a MAP for open-ended keys
- [ ] Create a VARIANT table and query it with `:` and `::`
- [ ] Solve the `user_daily` exercise with higher-order functions
