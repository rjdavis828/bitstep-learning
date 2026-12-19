---
id: p1-project
title: Project 1: Exploratory analysis on NYC taxi data
week: 4
minutes: 600
type: project
workspace: Workspace=/browse; Catalog=/explore/data
---
**Goal:** a clean, documented analysis that shows you can ingest raw files, clean them with PySpark, model them as Delta tables, and answer business questions in SQL. That's the day-to-day loop of a data engineer or analytics engineer.

**Deliverable:** notebooks plus a README in `01-exploratory-analysis/` of your portfolio repo, committed from your Git folder.

**What a hiring manager looks for:**
- measured data-quality decisions, not silent filters
- reproducibility: re-running gives the same result
- clear findings backed by charts
- an honest "what I'd do next"

```mermaid
flowchart LR
  A["Volume: raw Parquet + zone CSV"] -->|"conform() loader"| B[("trips_raw (Delta)")]
  Z["taxi_zone_lookup.csv"] --> ZT[("zones (Delta)")]
  B -->|"cleaning rules + DQ counts"| C[("trips_clean")]
  ZT --> C
  B --> DQ[("dq_results")]
  C --> Q["5 business questions in SQL"]
  Q --> V["Charts + README"]
```

## Steps

**1. Ingest.** You already have `trips_raw` (from the `conform()` loader) and `zones` from the Delta lessons. Confirm both, and that `trips_raw` was never modified, i.e. its history shows only writes and `OPTIMIZE`/`CLUSTER BY`:

```sql
SELECT _source_file, COUNT(*) FROM workspace.nyc_taxi.trips_raw GROUP BY ALL ORDER BY 1;
DESCRIBE HISTORY workspace.nyc_taxi.trips_raw;
```

**2. Profile before you clean.** Look at the data before deciding rules:

```python
raw = spark.table("workspace.nyc_taxi.trips_raw")
display(raw.summary())     # count, mean, stddev, min, quartiles, max per column

display(spark.sql("""
  SELECT date_trunc('MONTH', tpep_pickup_datetime) AS pickup_month, _source_file, COUNT(*) AS trips
  FROM workspace.nyc_taxi.trips_raw GROUP BY ALL ORDER BY 1
"""))
```

You'll find classic TLC problems:
- pickups dated 2002 or 2009 inside a 2024 file
- negative fares and totals (refunds and disputes)
- zero or NULL passenger counts
- `RatecodeID = 99`
- trips lasting days
- distances of thousands of miles

Write down what you see. Those notes become your cleaning rules.

**3. Clean, and measure what you removed.** Don't just filter. Record how many rows each rule flags. That table becomes part of your README.

```python
from pyspark.sql import functions as F

raw = spark.table("workspace.nyc_taxi.trips_raw")
duration_s = F.unix_timestamp("tpep_dropoff_datetime") - F.unix_timestamp("tpep_pickup_datetime")
# month the file is for, e.g. "yellow_tripdata_2024-02.parquet" -> 2024-02-01
file_month = F.to_date(F.regexp_extract("_source_file", r"(\d{4}-\d{2})", 1), "yyyy-MM")

# Each rule is "this row is bad". A NULL result counts as bad.
rules = {
    "pickup_outside_file_month": F.date_trunc("MONTH", "tpep_pickup_datetime").cast("date") != file_month,
    "non_positive_fare": F.col("fare_amount") <= 0,
    "negative_total": F.col("total_amount") < 0,
    "non_positive_distance": F.col("trip_distance") <= 0,
    "implausible_distance": F.col("trip_distance") > 200,
    "duration_out_of_range": ~duration_s.between(60, 4 * 3600),
    "unknown_zone": F.col("PULocationID").isin(264, 265) | F.col("DOLocationID").isin(264, 265),
    "invalid_ratecode": F.col("RatecodeID") == 99,
}
# NULL handling, rule by rule: a NULL fare/distance/time makes the trip unusable, so NULL counts as bad.
# A NULL RatecodeID or zone is just missing metadata (common in recent TLC files), so NULL counts as fine.
NULL_IS_OK = {"invalid_ratecode", "unknown_zone"}
rules = {name: F.coalesce(cond, F.lit(name in NULL_IS_OK)) for name, cond in rules.items()}

dq = raw.agg(F.count("*").alias("total_rows"),
             *[F.count_if(c).alias(name) for name, c in rules.items()])
display(dq)   # one row: how many rows each rule flags (a row can fail several rules)

any_bad = None
for cond in rules.values():
    any_bad = cond if any_bad is None else (any_bad | cond)

clean = raw.filter(~any_bad)
kept, total = clean.count(), raw.count()
print(f"kept {kept:,} of {total:,} rows ({kept / total:.1%})")
```

Note: `passenger_count` of 0 or NULL is **not** a removal rule. The fare is still real revenue. Flag it instead (`F.col("passenger_count").isNull() | (F.col("passenger_count") == 0)`) and exclude it only from questions about passengers. Deciding *which* questions a bad value affects is the judgment interviewers look for.

Save the DQ counts as a table, so they're reproducible and can be charted:

```python
dq_long = dq.selectExpr(
    "total_rows",
    "stack(%d, %s) AS (rule, flagged_rows)" % (len(rules), ", ".join(f"'{n}', {n}" for n in rules)),
).withColumn("pct", F.round(F.col("flagged_rows") / F.col("total_rows") * 100, 3)) \
 .withColumn("run_at", F.current_timestamp())
dq_long.write.mode("overwrite").saveAsTable("workspace.nyc_taxi.dq_results")
display(dq_long)
```

**4. Model.** Join in zone names for pickup and dropoff, and save the result:

```python
zones = spark.table("workspace.nyc_taxi.zones")
pu = zones.select(F.col("location_id").alias("PULocationID"),
                  F.col("borough").alias("pickup_borough"), F.col("zone").alias("pickup_zone"))
do = zones.select(F.col("location_id").alias("DOLocationID"),
                  F.col("borough").alias("dropoff_borough"), F.col("zone").alias("dropoff_zone"))

trips_clean = (clean
    .join(F.broadcast(pu), "PULocationID", "left")
    .join(F.broadcast(do), "DOLocationID", "left")
    .withColumn("trip_minutes", F.round(duration_s / 60, 1))
    .withColumn("pickup_date", F.to_date("tpep_pickup_datetime"))
    .withColumn("pickup_hour", F.hour("tpep_pickup_datetime"))
    .withColumn("is_weekend", F.dayofweek("tpep_pickup_datetime").isin(1, 7))
    .withColumn("passenger_count_valid", F.col("passenger_count") > 0))

trips_clean.write.mode("overwrite").option("overwriteSchema", "true").saveAsTable("workspace.nyc_taxi.trips_clean")
spark.sql("COMMENT ON TABLE workspace.nyc_taxi.trips_clean IS 'Cleaned yellow taxi trips 2024-01..03, one row per trip, zone names joined. Built by 02_clean notebook.'")
```

**5. Reconcile.** Prove nothing was lost by accident. Every raw row is either kept or flagged:

```python
flagged = raw.filter(any_bad).count()
assert kept + flagged == total, (kept, flagged, total)

# the zone join must not change the row count (no fan-out)
assert spark.table("workspace.nyc_taxi.trips_clean").count() == kept

# idempotency: running the notebook twice must give the same table
print(spark.table("workspace.nyc_taxi.trips_clean").agg(F.count("*"), F.sum("total_amount")).first())
```

Run the whole notebook a second time and confirm the printed count and sum are identical. `mode("overwrite")` makes it **idempotent**: re-running replaces instead of appending duplicates.

**6. Answer 5 business questions in SQL.** Pick your own or use these:
1. Which pickup zones are busiest at each hour of the day?
2. What's the average tip % by payment type and borough? (Then look into why cash tips are near zero. This is the kind of data insight interviewers love.)
3. What share of revenue comes from airport trips, and how long do they take?
4. How does revenue per minute change across the day?
5. How does demand differ between weekdays and weekends?

```sql
SELECT pickup_borough,
       CASE payment_type WHEN 1 THEN 'card' WHEN 2 THEN 'cash' ELSE 'other' END AS payment,
       ROUND(AVG(tip_amount / NULLIF(fare_amount, 0)) * 100, 1) AS avg_tip_pct,
       COUNT(*) AS trips
FROM workspace.nyc_taxi.trips_clean
GROUP BY ALL
ORDER BY trips DESC;
```

For question 1, use `QUALIFY` to keep the top zone per hour:

```sql
SELECT pickup_hour, pickup_zone, COUNT(*) AS trips
FROM workspace.nyc_taxi.trips_clean
GROUP BY ALL
QUALIFY ROW_NUMBER() OVER (PARTITION BY pickup_hour ORDER BY COUNT(*) DESC) = 1
ORDER BY pickup_hour;
```

**7. Visualize.** Make at least 3 charts with notebook visualizations: an hourly demand line, tip % by payment type as bars, and a DQ-rules bar chart from `dq_results`.

**8. Write the README** (template below).

## README template

```markdown
# NYC Taxi: Exploratory Analysis on Databricks

**Question:** What drives taxi demand and revenue in NYC?
**Data:** NYC TLC Yellow Taxi trips, Jan–Mar 2024, <N> rows. Zone lookup.
**Stack:** Databricks (serverless), PySpark, Spark SQL, Delta Lake, Unity Catalog.

## Pipeline
raw Parquet in a UC volume → `conform()` to one schema → `trips_raw` (Delta, untouched)
→ 8 cleaning rules with counts → `trips_clean` (+ zones) → SQL analysis

## Data quality
| Rule | Rows flagged | % |
|---|---|---|
| pickup_outside_file_month | … | … |
Kept X of Y rows (Z%). Reconciled: kept + flagged = total.

## Findings
1. … (chart)
2. …

## Decisions and trade-offs
- Kept trips with 0 passengers (real revenue); excluded them only from passenger analysis.
- …

## What I'd do next
…
```

> **On the job:** This exact shape (profile → rules with counts → reconcile → model → answer questions → document) is a typical first analytics or data-engineering assignment. The reconciliation step is what most juniors skip and seniors never do.

```quiz
Q: Why do we clean into a new table instead of running DELETE on trips_raw?
- [x] Raw data stays the source of truth, so you can re-derive and measure every rule
- [ ] DELETE isn't supported on Delta
- [ ] It's faster to write a new table
> Never destroy raw data. Clean into a new layer and keep the raw table for reprocessing and audits.

Q: Your DQ table shows rule counts that sum to more than the number of rows removed. Is that a bug?
- [ ] Yes, the counts must sum exactly
- [x] No, a row can fail several rules at once
> Rule counts overlap. The reconciliation check (kept + flagged = total) is the one that must hold exactly.

Q: What makes the cleaning notebook idempotent?
- [ ] Using broadcast joins
- [x] Writing with mode('overwrite') from an unchanged source, so re-runs produce the same table
- [ ] Running it on serverless
> An appending notebook would duplicate rows on every re-run.
```

## Checklist
- [ ] Confirm `trips_raw` and `zones` exist, and `trips_raw` was never modified
- [ ] Profile the raw data and note at least five data problems
- [ ] Clean with measured rules and save `dq_results`
- [ ] Write `trips_clean` with pickup and dropoff zone names joined in
- [ ] Reconcile (kept + flagged = total) and prove the notebook is idempotent
- [ ] Answer 5 business questions in SQL
- [ ] Build at least 3 charts from your results
- [ ] Commit the notebooks to `01-exploratory-analysis/` via your Git folder
- [ ] Write the project README with findings, data-quality numbers and decisions
