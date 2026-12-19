---
id: job-observability
title: "Observability: system tables, SQL alerts, data quality monitoring and runbooks"
week: 13
minutes: 120
type: lesson
workspace: SQL editor=/sql/editor; Jobs & Pipelines=/jobs
---
A platform you can't see into is one where stakeholders find problems before you do. **Observability** means you can answer three questions quickly: what's running, is it healthy, and is the data right? Databricks gives you **system tables** (a queryable record of the platform itself), **SQL alerts**, and pipeline **event logs**. You combine them into dashboards and alerts.

## The observability stack

```mermaid
flowchart TB
  subgraph Sources["What you can query"]
    J["system.lakeflow.* (jobs, runs, tasks)"]
    Q["system.query.history"]
    B["system.billing.usage"]
    A["system.access.audit and lineage"]
    E["pipeline event_log()"]
    D["your quality tables (quarantine, dq_results)"]
  end
  Sources --> DASH["Platform health dashboard"]
  Sources --> AL["SQL alerts → email / Slack / PagerDuty"]
  AL --> RB["Runbook: what to do"]
```

> **Free Edition:** System tables may be limited or unavailable on Free Edition. Run the queries below if you can; if not, keep them in your notes and use the Jobs UI run history, pipeline event logs and your own quality tables, which work everywhere. At a company, these queries are often your first week's most useful tools.

## Job health: system.lakeflow

Lakeflow system tables record jobs, runs and task runs. The table and column names in the schema browser are authoritative. Typical queries:

```sql
-- Failed job runs in the last 7 days
SELECT r.job_id, j.name, r.run_id, r.period_start_time, r.result_state, r.termination_code
FROM system.lakeflow.job_run_timeline r
LEFT JOIN (
  SELECT job_id, name FROM system.lakeflow.jobs
  QUALIFY ROW_NUMBER() OVER (PARTITION BY workspace_id, job_id ORDER BY change_time DESC) = 1
) j USING (workspace_id, job_id)
WHERE r.period_start_time >= current_timestamp() - INTERVAL 7 DAYS
  AND r.result_state IN ('FAILED', 'ERROR', 'TIMED_OUT', 'CANCELLED')   -- add 'BLOCKED' if you use queueing limits
ORDER BY r.period_start_time DESC;
```

```sql
-- Duration trend per job: is anything getting slower?
-- Long runs are split into hourly rows, and result_state is only set on the last one,
-- so first add up each run's rows, then average per day.
WITH runs AS (
  SELECT workspace_id, job_id, run_id,
         MIN(period_start_time) AS started,
         SUM(timestampdiff(SECOND, period_start_time, period_end_time)) AS seconds,
         MAX(result_state) AS result_state           -- the only non-NULL value
  FROM system.lakeflow.job_run_timeline
  WHERE period_start_time >= current_date() - INTERVAL 30 DAYS
  GROUP BY ALL
)
SELECT job_id, DATE(started) AS run_date, ROUND(AVG(seconds) / 60, 1) AS avg_minutes
FROM runs
WHERE result_state = 'SUCCEEDED'
GROUP BY ALL
ORDER BY job_id, run_date;
```

## Pipeline health: the event log

Every declarative pipeline writes an **event log**: updates, flow progress, expectation results, errors. Query it for your flagship:

```sql
-- Expectation pass/fail counts per dataset over time
SELECT timestamp,
       details:flow_progress.metrics.num_output_rows::bigint AS output_rows,
       origin.flow_name,
       explode(from_json(details:flow_progress.data_quality.expectations,
               'array<struct<name:string,dataset:string,passed_records:bigint,failed_records:bigint>>')) AS e
FROM event_log(TABLE(workspace.silver.orders_valid))
WHERE event_type = 'flow_progress' AND details:flow_progress.data_quality IS NOT NULL
ORDER BY timestamp DESC;
```

```sql
-- Errors in recent updates
SELECT timestamp, level, message
FROM event_log(TABLE(workspace.silver.orders_valid))
WHERE level IN ('ERROR', 'WARN')
ORDER BY timestamp DESC
LIMIT 50;
```

## Data health: freshness, volume, quality

Pipelines can succeed while the **data** is wrong or stale. Monitor the data itself. Build one table of health metrics that you append to on every run:

```sql
CREATE TABLE IF NOT EXISTS workspace.gold.data_health (
  checked_at TIMESTAMP, check_name STRING, value DOUBLE, threshold DOUBLE, ok BOOLEAN);

INSERT INTO workspace.gold.data_health
SELECT current_timestamp(), 'hours_since_ingest',
       timestampdiff(HOUR, MAX(_ingested_at), current_timestamp()), 26,
       timestampdiff(HOUR, MAX(_ingested_at), current_timestamp()) <= 26
FROM workspace.bronze.orders_raw
UNION ALL
SELECT current_timestamp(), 'orders_yesterday',
       COUNT(*), 50, COUNT(*) >= 50
FROM workspace.gold.fact_orders WHERE date_key = CAST(date_format(current_date() - 1, 'yyyyMMdd') AS INT)
UNION ALL
SELECT current_timestamp(), 'quarantine_pct_24h',
       100 * (SELECT COUNT(*) FROM workspace.silver.orders_quarantine WHERE _ingested_at >= current_timestamp() - INTERVAL 1 DAY)
           / GREATEST((SELECT COUNT(*) FROM workspace.bronze.orders_raw WHERE _ingested_at >= current_timestamp() - INTERVAL 1 DAY), 1),
       5, NULL;
UPDATE workspace.gold.data_health SET ok = value <= threshold WHERE check_name = 'quarantine_pct_24h' AND ok IS NULL;
```

Add this as a task at the end of `orders_daily` (a SQL task or notebook). Now you have history: you can chart volumes over time and spot anomalies, like Monday's orders down 60%.

**Lakehouse Monitoring** (data quality monitoring) can compute profiles and drift for tables automatically: null rates, distributions, and changes over time, with a generated dashboard and anomaly detection on freshness and completeness. Turn it on for key gold tables when available. Hand-written checks like the ones above remain the most precise for business rules.

## SQL alerts

A **SQL alert** runs a query on a schedule and notifies when a condition is met.

1. In the [SQL editor](ws:/sql/editor), save this query as `flagship_health_failures`:
   ```sql
   SELECT COUNT(*) AS failing_checks
   FROM workspace.gold.data_health
   WHERE checked_at >= current_timestamp() - INTERVAL 1 DAY AND NOT ok;
   ```
2. Open **Alerts → New alert**. Choose the query, set the condition `failing_checks > 0`, and set a schedule (e.g. hourly).
3. Add a notification destination: email for yourself; at companies, Slack, Teams or PagerDuty.
4. Write a **custom message** that links the runbook (below).

Alerts worth having on any data platform:

| Alert | Condition | Why |
|---|---|---|
| Job failed | Any failed run of a critical job | Obvious, but use job notifications too |
| **Data stale** | Hours since last ingest > SLO | Catches jobs that "succeed" with no data |
| **Volume anomaly** | Rows today < 50% of 7-day average | Catches upstream outages and filters gone wrong |
| Quality | Quarantine % > threshold | Catches source contract breaks |
| Cost | Daily DBUs > 2× 30-day average | Catches runaway jobs |

> **Tip:** **Alert fatigue is real.** An alert that fires daily and gets ignored is worse than none, because it trains people to ignore alerts. Every alert must be **actionable** (someone knows what to do) and **rare** (it fires only when something is really wrong). Review and tune alerts monthly.

## Runbooks

A **runbook** tells the on-call person (maybe you, at 6 a.m.) what to do. Keep one per critical job, in the repo next to the code:

```markdown
# Runbook: orders_daily

**What it does:** generate/ingest → orders_pipeline → quality gate → snapshot. Feeds the Revenue dashboard (Finance, 09:00 daily).
**SLO:** gold.daily_revenue complete for yesterday by 08:00 UTC.
**Owner:** data-platform · **Escalation:** #data-oncall → team lead

## If it fails
1. Open the failed run → first error class. See the debugging playbook table.
2. Ingestion `UnknownFieldException` → repair run (schema evolution; expected after source changes).
3. Quality gate failed → check quarantine reasons; if source issue, notify #checkout-eng; do NOT bypass the gate.
4. Fixed? → Repair run → confirm `data_health` all ok → post 🟢 in #data-status.

## If data is stale but the job succeeded
- Check new files in /Volumes/…/landing/orders (producer outage?) → contact checkout on-call.

## Useful queries
- Layer reconciliation: see docs/queries/reconcile.sql
- Last 10 runs: system.lakeflow.job_run_timeline filtered on job_id = 123
```

> **On the job:** In your first weeks, ask for the runbooks. If they don't exist, writing one for a pipeline you're learning is a perfect first contribution: you learn the system deeply, and the team gets something valuable.

```quiz
Q: A job has succeeded every day, but the dashboard hasn't shown new data for 3 days. Which alert would have caught it?
- [ ] Job failure notification
- [x] A data freshness alert (hours since last ingest > SLO)
- [ ] A cost alert
> Successful runs that process nothing are invisible to failure alerts.

Q: What makes an alert good? (choose all that apply)
- [x] It's actionable: someone knows what to do
- [x] It fires rarely, only on real problems
- [x] It links to a runbook
- [ ] It fires on every warning, to be safe
> Noisy alerts train people to ignore them.

Q: Where do declarative pipelines record expectation pass/fail counts?
- [x] The pipeline event log
- [ ] system.billing.usage
- [ ] The Delta transaction log of the source table
> event_log(TABLE(...)) exposes flow progress, data quality and errors.
```

## Checklist
- [ ] Try the `system.lakeflow` queries (or note they're unavailable) and find your flagship's runs
- [ ] Query your pipeline's event log for expectation results and errors
- [ ] Create the `data_health` table and add the health checks as the last task of `orders_daily`
- [ ] Create a SQL alert on failing health checks with a custom message
- [ ] Write a runbook for `orders_daily` and commit it to the repo
