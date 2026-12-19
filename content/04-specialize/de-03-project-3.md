---
id: p4-de-project
title: "Project 3 (Data Engineer): subscription analytics lakehouse with CDC, VARIANT events and MRR"
week: 12
minutes: 720
type: project
track: de
---
**Goal:** a second end-to-end project in a **different domain** from the flagship, built faster and more independently, which proves the skills transfer. The domain is a SaaS company. This is the type of company that hires many data engineers, and the type of data (subscriptions, plan changes, product events) you'll meet everywhere.

You get requirements, not step-by-step code. That's what tickets at work look like. Reuse patterns from the flagship.

## The business questions

1. What is **MRR** (monthly recurring revenue) each month, and how did it move: **new, expansion, contraction, churn, reactivation**?
2. Which plans and signup cohorts **retain** best?
3. Does **product engagement** (sessions, key actions) in the first 14 days predict churn?
4. What plan was a customer on **when** they did something? This needs a point-in-time join.

## Architecture

```mermaid
flowchart LR
  subgraph Sources["Generated sources (your generator notebook)"]
    S1["billing DB CDC: subscriptions (JSON: insert/update/delete, out of order)"]
    S2["product events (JSON, nested and evolving: VARIANT)"]
    S3["plans.csv (price list, changes rarely)"]
  end
  S1 --> B1["bronze.subscriptions_cdc"]
  S2 --> B2["bronze.events_raw (payload VARIANT)"]
  S3 --> B3["bronze.plans"]
  B1 -->|"AUTO CDC SCD2"| H["silver.subscriptions_history"]
  B2 -->|"expectations + quarantine, dedupe by event_id"| E["silver.events"]
  B3 --> P["silver.plans"]
  H --> M["gold.mrr_monthly (movements)"]
  P --> M
  E --> SE["gold.user_sessions (30-min inactivity)"]
  H --> F["gold.fact_events (plan at event time)"]
  E --> F
  M --> D["Dashboard: MRR waterfall, retention cohorts"]
  SE --> D
```

## Requirements

**Generator** (`src/generate_saas.py`): write it yourself, modelled on `generate_orders`.
- ~1,000 accounts; plans `free` (0), `starter` (29), `pro` (99), `business` (299), monthly.
- Subscription CDC events: create, upgrade, downgrade, cancel, reactivate, each with `account_id`, `plan`, `status`, `mrr`, `event_ts` and a monotonically increasing `seq` (per account). Shuffle the order within files; ~1% duplicates; ~2% hard **deletes** (GDPR erasure requests).
- Product events: `event_id`, `account_id`, `user_id`, `event_ts`, `event_type` (`login`, `create_project`, `invite_user`, `export`, …), and a nested `payload` whose fields **change over time**. Add a new field halfway through, so VARIANT earns its place.
- Widgets for batch count and landing path. State file so re-runs continue in time.

**Pipeline:** one declarative pipeline, three files (`01_subscriptions.sql`, `02_events.sql`, `03_gold.sql`).
- Bronze: Auto Loader streaming tables, reset disabled, `_source_file` and ingestion time kept.
- `silver.subscriptions_history`: `AUTO CDC ... SEQUENCE BY event_ts` (ties broken by `seq`: `SEQUENCE BY STRUCT(event_ts, seq)`), `APPLY AS DELETE WHEN op = 'delete'`, SCD Type 2 tracking `plan, status, mrr`. Sequencing by a timestamp makes `__START_AT`/`__END_AT` timestamps you can compare with month-end dates. Sequencing by `seq` alone would make them integers.
- `silver.events`: parse `payload` as VARIANT; expectations (non-null ids, timestamps not in the future); quarantine table with reasons; dedupe by `event_id`. In SQL-only pipelines, a simple way is an AUTO CDC SCD1 flow `KEYS (event_id)` into `silver.events`. Or write this one step in Python with `withWatermark(...).dropDuplicatesWithinWatermark(["event_id"])` (pipelines can mix SQL and Python files).
- `gold.mrr_monthly`: one row per account per month with `mrr_start`, `mrr_end` and `movement` ∈ {new, expansion, contraction, churn, reactivation, flat}; plus a summary by month and movement. Check `start + new + expansion + reactivation − contraction − churn = end` for every month.
- `gold.user_sessions`: sessionize events with a 30-minute inactivity gap (window functions: LAG + running SUM).
- `gold.fact_events`: each event with the plan **at event time** (point-in-time **LEFT** join to the SCD2 history, unknown member if none).

**Ops**
- Bundle with `dev`/`prod`; job: generate → pipeline → quality gate (MRR reconciliation, grain checks, freshness) → dashboard refresh.
- ≥6 pytest tests: MRR movement classification (every movement type, plus a same-month upgrade-then-downgrade), sessionization edges (exactly 30 minutes, single-event session), event dedupe.
- CI from the flagship workflow (copy it and add `paths:` for this folder).
- Dashboard: MRR waterfall (bar by movement), MRR trend, retention by signup cohort (heatmap), engagement vs. churn.
- `docs/cost-and-performance.md` and a short **data contract** for the events source (see "Data contracts" in the On the job phase).

## Hints, not answers

- MRR movement classification compares each account's MRR at the **end of month m** with the end of month m−1:
  - 0 → >0 is **new**, or **reactivation** if the account had MRR before
  - >0 → 0 is **churn**
  - otherwise up is **expansion** and down is **contraction**
- Build a month spine × accounts first (like the date spine in Phase 1), then join the SCD2 row valid at each month end.
- `__END_AT` is exclusive and NULL for current rows. Use `month_end >= __START_AT AND (month_end < __END_AT OR __END_AT IS NULL)`. With `STRUCT` sequencing, compare against the struct's `event_ts` field: `__START_AT.event_ts`.
- In SCD2, `APPLY AS DELETE WHEN` **closes** the current row (sets `__END_AT`); earlier versions stay. So a delete ends the account's history but doesn't erase it. For a GDPR erasure you need an explicit purge step as well: delete the key's rows from the history table and bronze (the DATA-105 ticket shows how, including `REORG … APPLY (PURGE)` and `VACUUM`). Decide and document whether erased accounts' past MRR stays as anonymized aggregates.
- The VARIANT field added halfway: `payload:new_field::string` returns NULL for old events. Show that in your README as a schema-evolution story.

## Put it in `03-specialization/` with

```text
03-specialization/
├── README.md                 # problem, architecture, decisions, how to run, screenshots
├── databricks.yml
├── resources/
├── src/
│   ├── generate_saas.py
│   ├── pipeline/01_subscriptions.sql, 02_events.sql, 03_gold.sql
│   ├── saas/                 # python package: mrr.py, sessions.py
│   └── quality_check.py
├── tests/
└── docs/
    ├── cost-and-performance.md
    └── data-contract-events.md
```

> **Interview:** This project gives you a second story with different interview hooks:
> - "How do you calculate MRR movements?"
> - "How did you handle a schema change in the event payload?"
> - "How do GDPR deletes interact with history tables?"
>
> Practise a 2-minute walkthrough for each project. Interviewers often ask "tell me about a project you're proud of", and having two lets you pick the one that best fits the job.

```quiz
Q: Under this project's definitions, an account goes from starter (29) to free (0) at month end. What is the MRR movement?
- [ ] Contraction
- [x] Churn: MRR went from >0 to 0
- [ ] Flat
> Moving to a free plan ends recurring revenue, which counts as churn for MRR purposes, even though the account still exists. Document this definition in your README.

Q: A GDPR deletion request arrives for an account. Using AUTO CDC SCD2 with APPLY AS DELETE WHEN, what happens to its history?
- [ ] All of the key's rows are removed, so its history disappears
- [x] The current row is closed (`__END_AT` set); earlier versions remain, so erasure needs a separate purge step
- [ ] Nothing changes at all
> In SCD2, deletes close the row and keep history. That's good for analytics, but not enough for a legal erasure, which needs an explicit purge of the key's rows (and of bronze).
```

## Checklist
- [ ] Write a one-page design doc in the README: questions, sources, tables, grain of each table, SLAs
- [ ] Build the generator with CDC (out of order, duplicates, deletes) and evolving VARIANT events
- [ ] Ingest with Auto Loader; build SCD2 subscriptions history with AUTO CDC and deletes handled
- [ ] Build silver events with expectations, quarantine and watermark dedupe
- [ ] Build `mrr_monthly` with movements and a passing reconciliation check
- [ ] Build `user_sessions` and `fact_events` (point-in-time LEFT join)
- [ ] Deploy with a bundle, schedule it, and add ≥6 pytest tests running in CI
- [ ] Build the dashboard (MRR waterfall, cohorts) and write the cost doc and data contract
