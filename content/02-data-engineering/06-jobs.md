---
id: p2-jobs
title: Lakeflow Jobs: orchestration, quality gates, retries, repair runs and backfills
week: 7
minutes: 150
type: lesson
workspace: Jobs & Pipelines=/jobs; Workspace=/browse
---
A pipeline that only runs when you click a button isn't a pipeline. **Lakeflow Jobs** orchestrate work: a **job** is a graph (DAG) of **tasks** with dependencies, plus schedules, triggers, parameters, retries, timeouts and notifications. In production, most of your on-call life happens in the job runs page, so this lesson also covers what to do when things fail.

## Task types

| Task type | Runs |
|---|---|
| Notebook | A notebook, with parameters as widgets |
| Pipeline | An update of a declarative pipeline |
| SQL | A query, dashboard refresh, alert or `.sql` file on a SQL warehouse |
| Python script / wheel | Packaged code (Phase 3) |
| dbt | A dbt project |
| **If/else condition** | Branches on a value, e.g. a task value |
| **For each** | Runs a nested task once per item in a list, e.g. backfill dates |
| Run job | Triggers another job |

Run the job below, make a task fail, then repair it:

```viz
job-dag
```

## Step 1: the quality-gate notebook

Create **`quality_check`** in `02-lakehouse-pipeline/src/`. It checks the **flagship** tables: hard failures stop the job, and soft metrics are passed downstream:

```python
from pyspark.sql import functions as F

failures = []

fact   = spark.table("workspace.gold.fact_orders")
silver = spark.table("workspace.silver.orders")

# 1) grain: one row per order in gold
n_rows, n_orders = fact.count(), fact.select("order_id").distinct().count()
if n_rows != n_orders:
    failures.append(f"fact_orders grain broken: {n_rows} rows for {n_orders} orders")

# 2) reconciliation: gold has exactly the silver orders (no fan-out, no loss)
n_silver = silver.count()
if n_rows != n_silver:
    failures.append(f"fact_orders has {n_rows} rows but silver.orders has {n_silver}")

# 3) the aggregate adds up to the fact
diff = spark.sql("""
  SELECT COALESCE((SELECT SUM(net_revenue) FROM workspace.gold.daily_revenue), 0)
       - COALESCE((SELECT SUM(net_amount)  FROM workspace.gold.fact_orders), 0) AS d
""").first().d
if diff != 0:
    failures.append(f"daily_revenue differs from fact_orders by {diff}")

# 4) freshness: bronze received data in the last 24 hours
latest = spark.table("workspace.bronze.orders_raw").agg(F.max("_ingested_at")).first()[0]
if latest is None or latest < spark.sql("SELECT current_timestamp() - INTERVAL 24 HOURS").first()[0]:
    failures.append(f"bronze is stale: last ingestion at {latest}")

# soft metric: % of raw records quarantined, passed to the next task
quarantined = spark.table("workspace.silver.orders_quarantine").count()
raw = spark.table("workspace.bronze.orders_raw").count()
quarantine_pct = round(100 * quarantined / raw, 2) if raw else 0.0
dbutils.jobs.taskValues.set(key="quarantine_pct", value=quarantine_pct)
print(f"quarantine: {quarantined}/{raw} = {quarantine_pct}%")

if failures:
    raise Exception("Quality gate failed:\n- " + "\n- ".join(failures))
print("All quality checks passed")
```

Run it interactively first. It should pass, because the pipeline dedupes and reconciles. That's the point of building silver and gold carefully.

## Step 2: a quarantine-alert notebook

Create **`quarantine_alert`**. It runs only when the If/else branch says the quarantine rate is too high:

```python
dbutils.widgets.text("quarantine_pct", "0")
pct = float(dbutils.widgets.get("quarantine_pct"))
raise Exception(f"Quarantine rate {pct}% is above the 5% threshold: check the source feed")
```

## Step 3: build the job

In [Jobs & Pipelines](ws:/jobs), choose **Create → Job**, name it **`orders_daily`**, and add these tasks:

| Task | Type | Depends on | Settings |
|---|---|---|---|
| `generate_data` | Notebook `generate_orders` | n/a | Parameter `batches = {{job.parameters.batches}}` |
| `run_pipeline` | Pipeline `orders_pipeline` | `generate_data` | **Retries: 2**, timeout 30 min |
| `quality_check` | Notebook `quality_check` | `run_pipeline` | n/a |
| `check_quarantine` | **If/else condition** | `quality_check` | `{{tasks.quality_check.values.quarantine_pct}}` `>` `5` |
| `quarantine_alert` | Notebook `quarantine_alert` | `check_quarantine` (**true** branch) | Parameter `quarantine_pct = {{tasks.quality_check.values.quarantine_pct}}` |

Then set at the job level:
- **Schedule:** daily at 06:00, in your time zone.
- **Notifications:** email on failure, if your workspace offers email. Otherwise check run history.
- **Max concurrent runs:** 1, so two runs never write the same tables at the same time.
- **Job parameters:** `batches`, default `1`. Passing `0` re-runs everything downstream without generating new data, which is useful for idempotency tests.

Click **Run now** and watch the graph. Then open a finished run and look at the **timeline**: how long did each task take?

> **Free Edition:** At most **5 tasks run concurrently**. This job runs mostly in sequence, so it fits. The generator gets about 2% of rows without a customer, so the quarantine rate sits around 3%: below the threshold, and the alert branch is skipped.

## Dynamic values

Jobs can pass values at runtime with `{{…}}` references in task parameters:

| Reference | Value |
|---|---|
| `{{job.id}}`, `{{job.run_id}}` | IDs for logging |
| `{{job.start_time.iso_date}}` | The run's start date, e.g. `2026-03-14` |
| `{{job.parameters.run_date}}` | A job-level parameter |
| `{{tasks.<task>.values.<key>}}` | A task value set with `dbutils.jobs.taskValues.set` |
| `{{tasks.<task>.result_state}}` | Whether an upstream task succeeded |

## When things fail: retries vs. repair runs

- **Retries** re-run a task automatically. Use them for **transient** errors: a throttled API, a spot instance lost, Auto Loader's deliberate schema-evolution stop. Retrying a code bug just fails three times.
- **Repair run** (on a failed run's page): after you fix the cause, re-run **only the failed and skipped tasks** of that run, keeping successful results. It's faster and cheaper than re-running everything, and the run keeps one history.
- **Timeouts** stop hung tasks from running (and costing) forever. Set them on every production task.

Practise it:
1. Break `quality_check` (e.g. change the threshold logic so it always fails), then run the job.
2. Confirm downstream tasks are **skipped** and you got the failure notification.
3. Fix the notebook, then click **Repair run** and select the failed task.

> **Warning:** Repair runs and retries are only safe if every task is **idempotent**: running it twice gives the same result as once. Your pipeline is (checkpoints + AUTO CDC + materialized views). The generator isn't, on purpose: it always generates new data. Know which of your tasks are and aren't.

## Idempotent, parameterized tasks and backfills

Some outputs are produced **per date**, like a daily snapshot. Make them idempotent with **`replaceWhere`**: overwrite exactly the slice for that date, so re-running a day replaces it instead of appending a duplicate.

Create **`status_snapshot`**:

```python
from pyspark.sql import functions as F

dbutils.widgets.text("run_date", "")
run_date = dbutils.widgets.get("run_date") or spark.sql("SELECT string(current_date())").first()[0]

snapshot = (spark.table("workspace.gold.fact_orders")
    .filter(F.to_date("order_ts") <= F.lit(run_date))
    .groupBy("status").agg(F.count("*").alias("orders"), F.sum("gross_amount").alias("amount"))
    .withColumn("snapshot_date", F.lit(run_date).cast("date")))

(snapshot.write
    .mode("overwrite")
    .option("replaceWhere", f"snapshot_date = '{run_date}'")   # replace only this day's slice
    .saveAsTable("workspace.gold.order_status_snapshot"))
print(f"wrote snapshot for {run_date}")
```

(The first run creates the table. `replaceWhere` needs it to exist with a `snapshot_date` column, so if the first run errors, run it once without that option.)

Add it to the job after `quality_check`, with parameter `run_date = {{job.start_time.iso_date}}`. Run it twice for the same date: the table still has one slice for that date.

**Backfill:** to fill past dates, create a separate job, **`orders_backfill`**, with a **For each** task:
- Inputs: `["2026-03-01", "2026-03-02", "2026-03-03"]`, or any dates in your data range.
- Nested task: notebook `status_snapshot` with `run_date = {{input}}`.
- Concurrency: 2.

Because the notebook is idempotent per date, you can safely re-run any day, in any order.

## Triggers beyond schedules

| Trigger | Fires when | Use for |
|---|---|---|
| **Scheduled** (cron) | A time | Daily/hourly batch |
| **File arrival** | New files land in a UC volume or external location | Event-driven ingestion with no wasted runs |
| **Table update** | Upstream tables are updated | Chaining across teams' pipelines |
| **Continuous** | Always running, restarted on failure | Streaming jobs |
| **Manual / API** | You or another system call it | Ad-hoc runs, orchestration from Airflow and similar |

> **Tip:** The job page can show its definition as YAML (look for **View as code** or the **⋮** menu). Copy it now. In Phase 3, that YAML becomes part of your Asset Bundle, so the job is version-controlled and deployable.

> **On the job:** Your first on-call week usually means a failed job notification at 07:00. The playbook:
> 1. Open the failed run and find the **first** failed task.
> 2. Read its error and output.
> 3. Decide: transient (repair now) or bug (fix, then repair)?
> 4. Check whether downstream consumers saw partial data. With Delta's atomic commits and a quality gate before publishing, they shouldn't.
> 5. Write two lines in the team channel: what failed, the impact, and the ETA.

> **Common mistake:** Making every task `mode("append")` "because it's faster". The first retry or repair run duplicates a day of data. Default to MERGE, `replaceWhere`, or streaming checkpoints, so every task is safe to re-run.

```quiz
Q: A task fails because of a bug in your code. What's the right recovery?
- [ ] Add 3 retries
- [x] Fix the code, then use Repair run to re-run only the failed and skipped tasks
- [ ] Re-run the whole job from the start
> Retries are for transient errors. Repair runs keep successful tasks and save time and cost.

Q: Why is `replaceWhere = "snapshot_date = '2026-03-14'"` used in the snapshot task?
- [x] Re-running that date replaces its slice instead of appending duplicates
- [ ] It makes the write faster
- [ ] It's required for For each tasks
> Idempotent per-date writes make retries, repairs and backfills safe.

Q: How does an If/else condition task get a number computed in a notebook?
- [ ] From the notebook's last printed line
- [x] The notebook calls dbutils.jobs.taskValues.set, and the condition reads `{{tasks.<task>.values.<key>}}`
- [ ] Through a shared temp view
> Task values pass small values between tasks in the same run.

Q: Which settings make a production job safer? (choose all that apply)
- [x] Timeouts on tasks
- [x] Max concurrent runs = 1 for jobs writing the same tables
- [x] A quality-gate task before consumers see data
- [ ] Retries on every task, including ones that fail on bad code
> Retries on bugs just delay the failure and burn compute.
```

## Checklist
- [ ] Create the `quality_check` notebook and run it against the flagship tables
- [ ] Create the `quarantine_alert` notebook
- [ ] Build the `orders_daily` job with generate → pipeline → quality gate → If/else branch
- [ ] Add a daily schedule, failure notifications, retries on the pipeline task and max concurrent runs = 1
- [ ] Break the quality check, see downstream tasks skipped, fix it, and use **Repair run**
- [ ] Add the idempotent `status_snapshot` task and run it twice for the same date
- [ ] Build an `orders_backfill` job with a For each task over three dates
- [ ] Open a run's timeline and note how long each task took
