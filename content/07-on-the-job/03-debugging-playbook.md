---
id: job-debugging
title: "The debugging playbook: failed jobs, wrong numbers, slow queries"
week: 13
minutes: 150
type: lesson
workspace: Jobs & Pipelines=/jobs; SQL editor=/sql/editor
---
Your value on a data team is measured on bad days. Something always breaks: a job fails at 6 a.m., a VP says revenue "looks off", a dashboard takes two minutes to load. People who debug **systematically** stay calm and fix things fast. This lesson is a playbook you can follow under pressure.

## The method

```mermaid
flowchart LR
  S["Symptom"] --> I["Impact: who's affected, how badly, since when?"]
  I --> E["Evidence: read the actual error / profile / counts"]
  E --> H["Hypothesis: one likely cause"]
  H --> T["Test it cheaply (a query, not a code change)"]
  T -->|"wrong"| H
  T -->|"confirmed"| F["Fix + verify"]
  F --> P["Prevent: test, expectation, alert, runbook"]
```

Rules that save hours:
- **Read the real error.** Scroll past the Java stack trace to the first line with an error class, like `[TABLE_OR_VIEW_NOT_FOUND]`. Databricks error classes are searchable and usually say exactly what's wrong.
- **Ask "what changed?"** Code (recent merges), data (new source behaviour, volume), config (permissions, compute), or the platform (a runtime change). Most incidents follow a change.
- **Reproduce small.** Re-run the failing query on one day, one key, one file.
- **Change one thing at a time**, and write down what you tried.

```viz
debug-triage
```

## Failed runs: the error catalogue

| Error (class or message) | What it usually means | First thing to check |
|---|---|---|
| `[TABLE_OR_VIEW_NOT_FOUND]` | Wrong name, wrong catalog/schema (dev vs. prod), or no `USE` privilege | Fully qualified name; bundle variables; `SHOW GRANTS` |
| `[UNRESOLVED_COLUMN.WITH_SUGGESTION]` | Typo, or the column was renamed or dropped upstream | `DESCRIBE HISTORY` on the source; lineage |
| `[INSUFFICIENT_PERMISSIONS]` / `PERMISSION_DENIED` | The **run-as identity** lacks a privilege | Who the job runs as; grants on catalog, schema, table |
| `[CAST_INVALID_INPUT]` | ANSI mode: a value can't be cast (e.g. `'N/A'` to INT) | Find bad rows with `try_cast(...) IS NULL`; quarantine |
| `[DIVIDE_BY_ZERO]` | ANSI mode: division by 0 | `try_divide`, or handle 0 explicitly |
| `[DELTA_MULTIPLE_SOURCE_ROW_MATCHING_TARGET_ROW_IN_MERGE]` | Duplicate keys in the MERGE source | Dedupe with `QUALIFY ROW_NUMBER()`; find why dupes exist |
| Schema mismatch on write / `[DELTA_FAILED_TO_MERGE_FIELDS]` | DataFrame schema ≠ table schema | Intended change → evolve deliberately; else fix code |
| Auto Loader `UnknownFieldException` | New source columns (by design in `addNewColumns`) | Let the job **retry**; check `_rescued_data` |
| `ConcurrentAppendException` / `[DELTA_CONCURRENT_…]` | Two writers changed the same files at the same time | Serialize jobs; disjoint writes; retries |
| `[NOT_SUPPORTED_WITH_SERVERLESS]`, `sparkContext` errors | RDD/JVM APIs or `cache()` on serverless | DataFrame API; serverless-compatible patterns |
| `ModuleNotFoundError` in a job | Library missing from the job environment | Job/task environment dependencies; pin versions |
| Driver OOM / "driver is unresponsive" | `collect()` / `toPandas()` on big data, huge broadcast | Keep it distributed; aggregate first |
| Streaming checkpoint errors after a code change | The new query is incompatible with saved state | New checkpoint + reprocess, if the source allows |
| Pipeline expectation failure (`FAIL UPDATE`) | A quality rule stopped bad data, as designed | Quarantine/event log for the rows; fix the source |

**Repair, don't restart.** After fixing, use **Repair run** on the failed job run: it re-runs only the failed tasks and their dependents, so successful upstream work isn't repeated. For pipelines, re-run the update; use a full refresh only if you really need to rebuild.

## Wrong numbers: reconcile layer by layer

"The numbers look wrong" is vague. Turn it into a **diff**. Start at the reported number and walk upstream, comparing counts and sums at each layer for the same slice (one day):

```sql
-- 1) How many orders does each layer think happened on the suspicious day?
SELECT 'bronze' AS layer, COUNT(DISTINCT order_id) AS orders FROM workspace.bronze.orders_raw
 WHERE to_date(try_cast(order_ts AS TIMESTAMP)) = DATE'2026-03-03'
UNION ALL
SELECT 'silver', COUNT(*) FROM workspace.silver.orders WHERE to_date(order_ts) = DATE'2026-03-03'
UNION ALL
SELECT 'quarantine', COUNT(DISTINCT order_id) FROM workspace.silver.orders_quarantine
 WHERE to_date(try_cast(order_ts AS TIMESTAMP)) = DATE'2026-03-03'
UNION ALL
SELECT 'gold fact', COUNT(*) FROM workspace.gold.fact_orders WHERE date_key = 20260303
UNION ALL
SELECT 'gold daily', SUM(orders_placed) FROM workspace.gold.daily_revenue WHERE order_date = DATE'2026-03-03';
```

Then, depending on where the numbers diverge:

```sql
-- 2) Fan-out: does the fact have duplicate keys? (should return nothing)
SELECT order_id, COUNT(*) FROM workspace.gold.fact_orders GROUP BY order_id HAVING COUNT(*) > 1;

-- 3) Did the table change recently, and how?
DESCRIBE HISTORY workspace.silver.orders LIMIT 20;

-- 4) What exactly changed between two versions? (rows added/removed)
--    Pick the version numbers from DESCRIBE HISTORY first; 3 is just an example.
SELECT 'added' AS change, * FROM (
  SELECT * FROM workspace.learn.dim_customer
  EXCEPT ALL SELECT * FROM workspace.learn.dim_customer VERSION AS OF 3)
UNION ALL
SELECT 'removed', * FROM (
  SELECT * FROM workspace.learn.dim_customer VERSION AS OF 3
  EXCEPT ALL SELECT * FROM workspace.learn.dim_customer);
```

(Time travel works on regular Delta tables, like the hand-built SCD2 table from Phase 2. For pipeline-managed tables, use the pipeline event log and the bronze history instead.)

The top causes of wrong numbers, in order of how often you'll see them:
1. **Definition differences** (gross vs. net, time zone, status filters): not a bug, but a missing agreement.
2. **Fan-out joins**: rows multiplied by a non-unique join key.
3. **Duplicates**: re-sent files, appends that should have been MERGEs, retries without idempotency.
4. **Late or incomplete data**: today isn't finished yet.
5. **Silently dropped rows**: INNER joins, NULL comparisons, expectations, watermarks.

## Slow: compare with a good run

1. **Run history.** Is it gradually slower (data growth) or suddenly slower (a change)? Compare task durations across the last 30 runs.
2. **Input size.** Did rows read jump? A lost checkpoint, a full refresh, or a non-incremental MV refresh reprocesses everything.
3. **Query profile.** Find the most expensive operator: a scan with no pruning, a shuffle, a skewed task, spill.
4. **Apply the fix** from the performance lesson (clustering, filters before joins, broadcast, fixing skew), **measure again**, and record before and after.

## Communicate while you debug

Post a short update **as soon as** you know about impact, even before you know the cause. Then update at the times you promised:

```text
🔴 orders_daily failed at 06:10 UTC (silver step). Impact: revenue dashboard shows data
through Mar 2 only. Cause: under investigation (looks like a schema change in the source).
Next update: 08:00 UTC.  — Alex (on-call)

🟢 Resolved 07:40 UTC. Cause: checkout added a field `coupon_code`; the stream stopped
by design and our retry limit was 0. Fix: retries set to 2 (PR #142), run repaired,
dashboard current. Follow-up: contract update with checkout team.
```

## Write the postmortem

For anything that affected users, write a **blameless postmortem** within a few days:

```markdown
## Incident: revenue dashboard stale for 4h (2026-03-03)
**Impact:** Finance's 09:00 review used data through Mar 2.
**Timeline:** 06:10 failure · 06:12 alert · 06:30 ack · 07:20 root cause · 07:40 resolved
**Root cause:** New source column stopped the Auto Loader stream (expected behaviour);
the job had max_retries = 0, so nothing restarted it.
**What went well:** Alert fired within 2 minutes; status updates every hour.
**What we'll change:** (1) retries ≥ 2 on ingestion tasks [done]; (2) freshness alert at 07:30
[owner: Alex, Mar 10]; (3) contract: checkout announces schema changes [owner: Sam].
```

**Blameless** means asking what about the **system** allowed this, not who messed up. That's how teams actually get more reliable.

> **On the job:** Keep a personal **debugging log**: date, symptom, cause, fix, and how you found it. After six months it's the most valuable document you own, and it gives you great answers for "tell me about a hard bug you solved".

> **Common mistake:** Changing code before understanding the problem: bumping cluster size, adding `dropDuplicates()` everywhere, or doing a full refresh "to see if it helps". You might hide the symptom and keep the bug, and lose the evidence you needed to find it.

```quiz
Q: A MERGE fails with DELTA_MULTIPLE_SOURCE_ROW_MATCHING_TARGET_ROW_IN_MERGE. What's the right fix?
- [x] Deduplicate the source to one row per key (and find out why duplicates appeared)
- [ ] Add dropDuplicates() to the target table
- [ ] Switch to INSERT INTO
> The error means the source has several rows per merge key. Fix the source, then prevent recurrence.

Q: Revenue in gold is 8% higher than in silver for the same day. Most likely cause?
- [x] A join that fans out (non-unique key in a dimension), or duplicate rows
- [ ] Silver is missing data
- [ ] Photon rounding
> Higher totals downstream almost always mean rows were multiplied.

Q: A job failed in its 4th of 6 tasks. You fixed the bug. What do you do?
- [ ] Re-run the whole job from the start
- [x] Repair the run, re-running only the failed task and its dependents
- [ ] Delete the job and recreate it
> Repair runs avoid repeating successful (and possibly non-idempotent) work.

Q: What's the first thing to post when a critical pipeline fails?
- [x] Impact and an ETA for the next update, even before the cause is known
- [ ] Nothing until it's fixed
- [ ] The full stack trace
> Stakeholders need to know what's affected. Silence erodes trust faster than failures do.
```

## Checklist
- [ ] Walk through every branch of the triage widget and note one new thing you learned
- [ ] Break your dev flagship on purpose (rename a column in a source file) and debug it with the method
- [ ] Run the layer-by-layer reconciliation query for one day of your flagship
- [ ] Use Repair run on a failed job run
- [ ] Write a status update and a blameless postmortem for the incident you caused
- [ ] Start your personal debugging log
