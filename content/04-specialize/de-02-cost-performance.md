---
id: p4-de-cost
title: Cost engineering: DBUs, system tables, classic vs. serverless, and a cost write-up
week: 11
minutes: 150
type: lesson
track: de
workspace: SQL editor=/sql/editor; Jobs & Pipelines=/jobs
---
Senior data engineers talk about **cost per pipeline run** as easily as about correctness. Managers notice the engineer who says "this change cut the nightly job from $14 to $3". This lesson covers:
- how Databricks bills
- where to find the numbers
- the levers that matter
- a one-page write-up for your portfolio

## How billing works

```mermaid
flowchart LR
  W["Your workload: job task, pipeline update, SQL query, notebook"] --> C["Compute: serverless, classic cluster or SQL warehouse"]
  C --> U["Usage in DBUs (Databricks Units) per hour, by SKU"]
  U --> P["× list price per DBU for that SKU"]
  P --> B["$ cost (classic: plus your cloud bill for VMs)"]
```

- A **DBU** is a normalized unit of processing per hour. Different products (**SKUs**) have different DBU prices: jobs compute, all-purpose compute, SQL warehouses, serverless, pipelines, model serving.
- **Serverless:** Databricks runs the machines; you pay DBUs only, which include the infrastructure.
- **Classic compute:** VMs run in **your cloud account**. You pay Databricks DBUs **plus** the cloud provider for the VMs, disks and networking.
- **All-purpose (interactive) compute costs more per DBU than jobs compute.** Running scheduled production work on an interactive cluster is a classic waste.

> **Free Edition:** Free Edition doesn't bill you, but has daily usage quotas. If you exceed them, compute stops until the quota resets. The same habits apply. The queries below use system tables, which may be limited on Free Edition. Where a query fails, use the run history (durations) and query profiles (bytes read) instead.

## Find the numbers: system tables

`system.billing.usage` has one row per usage record:
- `usage_quantity` with a `usage_unit`
- the SKU
- `usage_metadata` saying which job, pipeline, warehouse or notebook it was for

`system.billing.list_prices` has the price per SKU over time.

**Daily DBUs by product (last 30 days):**

```sql
SELECT usage_date, billing_origin_product, ROUND(SUM(usage_quantity), 2) AS dbus
FROM system.billing.usage
WHERE usage_date >= current_date() - INTERVAL 30 DAYS
  AND usage_unit = 'DBU'
GROUP BY ALL
ORDER BY usage_date, dbus DESC;
```

**Estimated list cost per job (join prices valid at the time of usage):**

```sql
SELECT u.usage_metadata.job_id                          AS job_id,
       ROUND(SUM(u.usage_quantity), 2)                  AS dbus,
       ROUND(SUM(u.usage_quantity * p.pricing.default), 2) AS est_list_cost_usd
FROM system.billing.usage u
JOIN system.billing.list_prices p
  ON u.sku_name = p.sku_name
 AND u.cloud = p.cloud
 AND u.usage_start_time >= p.price_start_time
 AND (p.price_end_time IS NULL OR u.usage_start_time < p.price_end_time)
WHERE u.usage_date >= current_date() - INTERVAL 30 DAYS
  AND u.usage_unit = 'DBU'
  AND u.usage_metadata.job_id IS NOT NULL
GROUP BY ALL
ORDER BY est_list_cost_usd DESC;
```

Swap `job_id` for `usage_metadata.dlt_pipeline_id` (pipelines) or `usage_metadata.warehouse_id` (SQL). List price isn't what your company pays, since negotiated discounts apply, but it's the right number for comparing before vs. after.

**Name the jobs:** join `system.lakeflow.jobs` on `job_id` to get names. Keep the latest row per job, because the table records changes over time:

```sql
SELECT job_id, name FROM system.lakeflow.jobs
QUALIFY ROW_NUMBER() OVER (PARTITION BY workspace_id, job_id ORDER BY change_time DESC) = 1;
```

**Slowest and heaviest queries (SQL warehouses and serverless):**

```sql
SELECT statement_type, executed_by, total_duration_ms, read_bytes, produced_rows,
       LEFT(statement_text, 120) AS sql_start
FROM system.query.history
WHERE start_time >= current_date() - INTERVAL 7 DAYS
ORDER BY read_bytes DESC
LIMIT 20;
```

**Attribute cost to teams:** put **tags** on jobs, pipelines and warehouses (`team: growth`, `project: orders`). They appear in `custom_tags` on usage rows, so you can group by `custom_tags['team']`. Most companies require tags, and untagged spend is a common FinOps ticket.

## Classic compute: the choices you'll make at a company

Many companies still run classic clusters, especially for big batch jobs or special libraries. The decisions:

| Choice | Guidance |
|---|---|
| **Job cluster vs. all-purpose** | Scheduled work runs on **job clusters** (created per run, cheaper SKU). All-purpose is for interactive development |
| **Node type** | Memory-optimized for joins/aggregations with big state; compute-optimized for CPU-heavy transforms; storage-optimized for heavy disk cache use |
| **Autoscaling** | Set min/max workers; good for variable load. For short fixed jobs, a fixed size can be cheaper (no scale-up lag) |
| **Spot / preemptible instances** | Big savings on workers, with the risk of being reclaimed. Keep the driver on-demand |
| **Auto-termination** | Always set on all-purpose clusters (e.g. 30–60 min) |
| **Cluster policies** | Admin-defined limits (max size, required tags, allowed node types), so teams can't create a 100-node cluster by accident |
| **Photon** | Usually lowers cost per query for SQL/DataFrame workloads despite a higher DBU rate, because the job finishes much faster. Measure |
| **Pools** | Pre-warmed idle instances to cut startup time for many short jobs |

**Serverless vs. classic** in one sentence for interviews: serverless removes tuning and idle cost, and starts fast. Classic gives control (special libraries, init scripts, RDD/Scala code, specific hardware) and can be cheaper for large, steady, well-tuned workloads.

## Levers that actually move cost

| Lever | Why it helps | Typical size of win |
|---|---|---|
| **Process incrementally** (streaming tables, Auto Loader, MVs with incremental refresh, MERGE on changed rows) | Stop reprocessing all history every run | Often 10×+ |
| **Right-size schedules** | Hourly when daily would do is 24× the runs | Up to 24× |
| **Read less** (clustering, filters, select only needed columns) | Fewer bytes, smaller shuffles | 2–50× on bytes read |
| **Jobs compute, not all-purpose** | Cheaper SKU for scheduled work | Significant |
| **Auto-stop / auto-termination** | No idle compute | Removes idle waste entirely |
| **Kill zombie work** | Jobs nobody uses, dashboards refreshing every 5 minutes for nobody | 100% of that cost |
| **Avoid Python UDFs** | Native engine (Photon) is far faster | 2–10× for that step |
| **Fix fan-out joins and skew** | Less data and fewer straggler tasks | Varies |

> **On the job:** The fastest cost wins are almost never clever tuning. Look for:
> - a job scheduled every 15 minutes that feeds a weekly report
> - a full-refresh table that could be incremental
> - an all-purpose cluster that never terminates
> - an untagged warehouse with a 2-hour auto-stop
>
> Run the per-job cost query, sort descending, and start at the top.

## Exercise: measure, change, measure

Use your flagship (prod target):
1. **Baseline:** record from run history the duration of each `orders_daily` task over 3 runs, and from the pipeline update the time per flow. If system tables work, also record DBUs.
2. **Pick one lever.** Options:
   - Make `gold.daily_revenue` read from `fact_orders` incrementally, or make sure the MV refreshes incrementally. Check the event log's planning information for the refresh technique.
   - Add `CLUSTER BY (date_key)` to `fact_orders` and measure dashboard query bytes.
   - Change the schedule from hourly to daily (if you'd set it hourly).
3. **Measure again** with the same number of batches.
4. **Write it up** (below).

Check how a materialized view refreshed:

```sql
SELECT timestamp, details:planning_information
FROM event_log(TABLE(workspace.gold.daily_revenue))
WHERE event_type = 'planning_information'
ORDER BY timestamp DESC
LIMIT 5;
```

## The write-up: `docs/cost-and-performance.md`

```markdown
## Baseline (3 runs, 1 batch each)
orders_daily: 6m10s median; pipeline update 4m05s; fact_orders refresh 1m50s (full recompute).

## Change
Clustered fact_orders by date_key; confirmed daily_revenue refreshes incrementally
(planning_information: ROW_BASED).

## Result
Pipeline update 4m05s → 2m20s; dashboard "last 7 days" query 410 MB → 22 MB read.

## At 100× the data I would…
- keep everything incremental (no full refreshes on the hot path)
- move the generator out of the job (real sources land on their own)
- set job tags and a budget alert; review the per-job cost query weekly
```

(The numbers are illustrative. Use yours.) **Include "At 100× the data I would…".** It's the paragraph interviewers ask about.

```quiz
Q: A scheduled nightly job runs on an all-purpose cluster that's also used for development. What's the cost problem?
- [x] All-purpose compute has a higher DBU rate than jobs compute, and the cluster idles between uses
- [ ] Jobs can't run on all-purpose clusters
- [ ] Nothing, it's the same price
> Schedule production work on job compute (or serverless jobs). Keep all-purpose for interactive use.

Q: Which column lets you attribute usage to a specific job in system.billing.usage?
- [ ] sku_name
- [x] usage_metadata.job_id
- [ ] billing_origin_product
> usage_metadata holds the job, pipeline, warehouse and notebook identifiers.

Q: What's usually the biggest cost lever for a pipeline that rebuilds its tables from all history every hour?
- [ ] Switching to Photon
- [ ] Bigger nodes
- [x] Making it incremental, and checking whether hourly is really needed
> Reprocessing less data, less often, beats tuning.

Q: Why join list_prices with a time range rather than just on sku_name?
- [x] Prices change over time; usage should be priced at the rate valid when it happened
- [ ] sku_name isn't unique within a single day
- [ ] The join is faster
> list_prices has price_start_time and price_end_time for each SKU price.
```

## Checklist
- [ ] Run the daily-DBU and per-job cost queries (or record durations from run history if unavailable)
- [ ] Explain DBU, SKU, and the difference between serverless and classic billing in your notes
- [ ] Record a 3-run baseline for `orders_daily`
- [ ] Apply one cost or performance lever and measure again
- [ ] Write `docs/cost-and-performance.md` with before/after numbers and "At 100× the data I would…"
