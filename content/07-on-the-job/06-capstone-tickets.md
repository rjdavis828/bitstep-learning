---
id: job-capstone
title: "Capstone: a sprint of real tickets on your flagship"
week: 14
minutes: 900
type: project
---
This is your simulated first sprint. Each ticket is the kind of work data teams actually assign to new hires. Treat them as real:
- **branch per ticket**, PR with What/Why/How tested/Risk
- tests or checks where they make sense
- deploy through your bundle (dev first)
- close each ticket with evidence

Do them in order; they get harder. You're done when every ticket meets its acceptance criteria and you've written a short **sprint review** (at the end).

```mermaid
flowchart LR
  T1["DATA-101 add a column + backfill"] --> T2["DATA-102 duplicate revenue bug"]
  T2 --> T3["DATA-103 late-arriving data"]
  T3 --> T4["DATA-104 slow dashboard"]
  T4 --> T5["DATA-105 GDPR erasure"]
  T5 --> T6["DATA-106 onboard a new source"]
  T6 --> T7["DATA-107 incident + postmortem"]
```

---

## DATA-101: Add `discount_amount` to orders (P2)

**Request (from Ops):** "We started giving discounts. We need revenue after discounts on the dashboard."

**Acceptance criteria**
- [ ] The generator emits a `discount_pct` (0, 5, 10 or 20) on ~30% of **new** orders. Old files don't have it.
- [ ] `silver.orders` has `discount_pct` (NULL → 0 for historical orders, documented).
- [ ] `gold.fact_orders` gains `discount_amount` and `net_amount_after_discount`; `net_amount` keeps its old meaning (never silently redefine a column people already use). `daily_revenue` gains `discounts`.
- [ ] Historical revenue doesn't change (reconcile before/after for dates before the change).
- [ ] Column comments and the metric definitions are updated; the dashboard shows discounts.

**Hints:** Auto Loader schema evolution picks up the new field (a retry may be needed). Think about `COALESCE`, and about why changing `net_amount` in place would break every existing report (see "Handling change" in the requirements lesson).

---

## DATA-102: Revenue is double-counted for some customers (P1)

**Report (from Finance):** "Revenue for customers in Austin on the 14th looks about twice as high as the orders we see in the app."

**Setup (break it yourself):** in your dev environment, change the `gold.dim_customer` join in `fact_orders` (from the dimensional-modelling lesson) to join on `customer_id` only, without the point-in-time condition. Make sure a few customers have two versions first (re-run the generator's customer-update step). Run the pipeline. Then pretend you didn't do it.

**Acceptance criteria**
- [ ] Root cause found with evidence: the layer-by-layer reconciliation and a fan-out query.
- [ ] Fix merged; revenue reconciles between silver and gold for every day.
- [ ] A **grain test** (no duplicate `order_id` in `fact_orders`) is added to the quality gate, and you've shown it would have caught the bug.
- [ ] Stakeholder update written: what was wrong, which dates/customers were affected, and that it's fixed.

---

## DATA-103: Late-arriving orders are missing from yesterday's numbers (P2)

**Report (from Ops):** "Yesterday's orders on the dashboard at 9 a.m. are always ~5% lower than what we see a day later."

**Acceptance criteria**
- [ ] Explain why: files for a day keep arriving after the job runs, and status changes arrive later.
- [ ] Make it happen: add a `late_pct` option to the generator that writes ~5% of each day's orders into a file dated the **next** day (`order_ts` yesterday, file landed today).
- [ ] Start recording a baseline: after each job run, append `(snapshot_ts, order_date, orders_placed)` from `daily_revenue` to `workspace.gold.revenue_snapshots`. This becomes your "first published" number.
- [ ] Quantify it: after a few runs, compare each day's first snapshot with its current count.
- [ ] Choose and implement a fix:
  - (a) the dashboard shows "complete through" (the last fully settled day), **or**
  - (b) a reprocessing window that recomputes the last N days every run, **or**
  - (c) both.
- [ ] Document the trade-off in the README ("Decisions & trade-offs").

---

## DATA-104: The revenue dashboard is slow (P3)

**Report (from an exec):** "The revenue page takes ages to load in the morning."

**Acceptance criteria**
- [ ] Make it slow enough to measure: build `workspace.sandbox.fact_orders_big` by cross-joining `fact_orders` with `range(200)` (shifting `order_id` and dates), and point a copy of the dashboard at it.
- [ ] Measure first: each dataset's query time and bytes read (query history / profile). Run `SET use_cached_result = false;` in the SQL editor so the result cache doesn't hide the real cost.
- [ ] Identify the most expensive query and why (full scan? a big join done at query time?).
- [ ] Apply one fix (e.g. point the KPIs at the pre-aggregated `daily_revenue` or the metric view, cluster `fact_orders` by `date_key`, or reduce the default date range) and **measure again**.
- [ ] Before/after table in the PR.

---

## DATA-105: GDPR erasure request for customer 1042 (P1, legal deadline)

**Request (from Legal):** "Customer 1042 has requested erasure of their personal data. Confirm when done."

**Acceptance criteria**
- [ ] A list of **every table** containing their personal data, found via lineage and `information_schema` (bronze CDC files, silver history, gold dims, any sandbox copies).
- [ ] Personal fields removed or anonymized everywhere, while keeping order facts with an anonymized customer (decide and document).
- [ ] Old versions purged so time travel can't recover the data. Practise on a **copy** (`CREATE TABLE workspace.sandbox.orders_copy DEEP CLONE …`):
  1. `DELETE FROM … WHERE customer_id = 1042`. With **deletion vectors** (on by default), this only marks rows as deleted; the bytes are still in the Parquet files.
  2. `REORG TABLE … APPLY (PURGE)` rewrites those files without the deleted rows.
  3. `VACUUM` removes the old files once they're past the retention period (7 days by default). Serverless won't let you disable the retention safety check, so in practice the purge completes after the retention window. Shortening `delta.deletedFileRetentionDuration` on the copy is something to try, but **never** do that on a production table, because it breaks time travel and running readers.
  4. Run `VACUUM … DRY RUN` to see which files would be removed, and record the date the purge will complete in your note to Legal.
- [ ] Raw files in the landing volume handled. **Don't rewrite a landing file in place.** Auto Loader treats the rewritten file as new and re-ingests it, creating duplicates. Delete the file (or move it to a restricted archive with the customer's rows removed), and remove the matching bronze rows yourself.
- [ ] Less obvious places checked: the pipeline event log, `system.query.history` (SQL text with literal emails), clones and sandbox copies, exported CSVs, and dashboards with cached results.
- [ ] A short written confirmation for Legal: what was deleted, where, when, and what remains (anonymized aggregates).

**Hints:** this is why bronze retention policies and keeping PII out of logs matter. A `DELETE` alone isn't enough: deletion vectors, old Parquet files and Delta history still hold the data until purged and vacuumed. Streaming tables that read bronze may need `skipChangeCommits`, or a full refresh after deletes.

---

## DATA-106: Onboard a new source: product reviews (P2)

**Request (from Product):** "We now have product reviews exported as JSON files daily. Can we get average rating per product into the gold model?"

**Acceptance criteria**
- [ ] Write a small generator for `landing/reviews` (review_id, product_id, customer_id, rating 1–5, text, created_ts), with some bad rows (rating 0 or 6, unknown product).
- [ ] A **data contract** (YAML) for the reviews source.
- [ ] Bronze → silver with expectations and quarantine, in a new pipeline file `04_reviews.sql`, added to the bundle.
- [ ] Gold: `dim_product` gains `avg_rating` and `review_count`, **or** a new `fact_reviews` (justify the choice: grain!).
- [ ] Optional (ML/GenAI track): `ai_analyze_sentiment(text)` in silver, tested on 100 rows first.
- [ ] Unit tests for any Python logic; CI green.

---

## DATA-107: Incident: the pipeline failed overnight (P1)

**Setup:** in dev, change the generator so one batch writes `quantity` as a string like `"2 units"`, set the silver expectation on quantity to `FAIL UPDATE` temporarily, and **turn off the alerts** from the observability lesson (that's how teams end up with "nobody noticed"). Run the job.

**Hint:** fixing the code isn't enough. The bad file is still in landing, so a repair run fails again unless you quarantine it: move it out, or switch the expectation back to `DROP ROW` so the bad rows go to quarantine with a reason.

**Acceptance criteria**
- [ ] Status updates posted in the incident format (impact, next update), then resolution.
- [ ] Root cause and fix, with a repair run.
- [ ] **Prevention:** alerts turned back on, plus a failure notification on the job, both tested.
- [ ] A blameless **postmortem** committed to `docs/postmortems/`.
- [ ] The `orders_daily` runbook updated with what you learned.

---

## Sprint review (write this last)

In `docs/sprint-review.md`, write one paragraph per ticket:
- what you delivered
- the evidence (numbers, screenshots)
- what you'd do differently

Then answer: "Which ticket taught you the most, and why?". That's a ready-made interview answer.

> **Interview:** These tickets map directly onto behavioural questions:
> - "Tell me about a bug you found in production" → DATA-102
> - "Tell me about a time you worked with a non-technical stakeholder" → DATA-103 or DATA-105
> - "Tell me about improving performance" → DATA-104
> - "Tell me about an incident" → DATA-107
>
> Write each as a STAR story (see "Behavioural interviews").

```quiz
Q: For DATA-105 (GDPR erasure), why isn't DELETE FROM enough on a Delta table?
- [x] Old data files and table history still contain the data until they're vacuumed after the retention period
- [ ] DELETE doesn't work on Delta tables
- [ ] DELETE only hides rows from the current user
> Time travel keeps old versions readable, and with deletion vectors DELETE only marks rows. Erasure needs DELETE, then REORG … APPLY (PURGE), then VACUUM after retention, plus handling of raw files, logs and copies.

Q: For DATA-101, why reconcile historical revenue before and after adding discounts?
- [x] To prove the change didn't silently alter past numbers stakeholders already reported
- [ ] Because Delta requires it
- [ ] To test Auto Loader
> A change that moves historical numbers needs explaining before anyone notices.
```

## Checklist
- [ ] DATA-101: new column end to end with a backfill and an unchanged-history reconciliation
- [ ] DATA-102: fan-out bug found with evidence, fixed, and a grain test added
- [ ] DATA-103: late-data impact quantified and a documented fix
- [ ] DATA-104: dashboard query measured, improved and re-measured
- [ ] DATA-105: erasure across all tables, files and history, with a confirmation note
- [ ] DATA-106: new source onboarded with a contract, expectations, gold changes and tests
- [ ] DATA-107: incident handled with updates, alerting and a postmortem
- [ ] Sprint review written in `docs/sprint-review.md`
