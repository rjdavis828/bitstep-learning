---
id: p4-an-project
title: "Project 3 (Analyst): a self-serve analytics product for a SaaS business"
week: 12
minutes: 720
type: project
track: analyst
---
**Goal:** show you can turn raw data into **trustworthy, self-serve analytics** for a business you didn't build the pipeline for: clear metric definitions, a semantic layer, an executive dashboard, a Genie space with measured accuracy, and a written analysis with a recommendation. This is what analytics engineers and senior analysts deliver.

## The scenario

You've joined a SaaS company's data team. The CFO wants one trusted view of **revenue health**. The Head of Product wants to know **which behaviours predict churn**. Each team currently has its own spreadsheet with different numbers.

## Data

Generate the SaaS data. You don't need the full pipeline from the DE project, so build gold tables directly with SQL:

```sql
CREATE SCHEMA IF NOT EXISTS workspace.saas;

-- Deterministic pseudo-random numbers in [0, 1): the same input always gives the same value,
-- so re-running the generator reproduces the same data (rand() inside CTEs is not reproducible).
-- pmod keeps the hash positive without overflow.

-- 1,500 accounts with a signup date, plan, region, channel and an account-level engagement score
CREATE OR REPLACE TABLE workspace.saas.accounts AS
SELECT id AS account_id,
       date_add(DATE'2025-01-01', CAST(pmod(hash(id, 'signup'), 420) AS INT))       AS signup_date,
       element_at(array('starter', 'pro', 'business'), CAST(pmod(hash(id, 'plan'), 3) AS INT) + 1)       AS plan,
       element_at(array('US', 'EU', 'APAC'), CAST(pmod(hash(id, 'region'), 3) AS INT) + 1)            AS region,
       element_at(array('organic', 'paid', 'partner'), CAST(pmod(hash(id, 'channel'), 3) AS INT) + 1) AS channel,
       pmod(hash(id, 'engagement'), 1000) / 1000.0                                  AS engagement   -- 0..1
FROM range(1, 1501);

-- Monthly subscription snapshots. Monthly churn risk depends on plan, channel and engagement,
-- so there is a real signal for your analysis to find.
CREATE OR REPLACE TABLE workspace.saas.subscription_months AS
WITH months AS (
  SELECT a.*, m AS month
  FROM workspace.saas.accounts a
  LATERAL VIEW explode(sequence(trunc(a.signup_date, 'MM'), DATE'2026-02-01', INTERVAL 1 MONTH)) t AS m
),
scored AS (
  SELECT *,
         CASE plan WHEN 'starter' THEN 29 WHEN 'pro' THEN 99 ELSE 299 END AS list_mrr,
         0.04
           * CASE plan    WHEN 'starter' THEN 1.5 WHEN 'pro' THEN 1.0 ELSE 0.6 END
           * CASE channel WHEN 'paid'    THEN 1.4 WHEN 'organic' THEN 1.0 ELSE 0.7 END
           * (1.5 - engagement)                                           AS churn_risk    -- ~1% to ~13% a month
  FROM months
),
flagged AS (
  SELECT *,
         MIN(CASE WHEN month > trunc(signup_date, 'MM')
                   AND pmod(hash(account_id, month), 10000) / 10000.0 < churn_risk
                  THEN month END) OVER (PARTITION BY account_id)          AS churn_month
  FROM scored
)
SELECT account_id, month, plan, region, channel, signup_date, engagement,
       CASE WHEN churn_month IS NOT NULL AND month >= churn_month THEN 0 ELSE list_mrr END AS mrr
FROM flagged;

-- Derived month-over-month view: the building block for churn, NRR and cohorts
CREATE OR REPLACE VIEW workspace.saas.account_months AS
SELECT *,
       COALESCE(LAG(mrr) OVER (PARTITION BY account_id ORDER BY month), 0) AS prev_mrr,
       COALESCE(LAG(mrr) OVER (PARTITION BY account_id ORDER BY month), 0) > 0 AS is_start_active,
       COALESCE(LAG(mrr) OVER (PARTITION BY account_id ORDER BY month), 0) > 0 AND mrr = 0 AS is_churned,
       CAST(months_between(month, trunc(signup_date, 'MM')) AS INT)       AS months_since_signup
FROM workspace.saas.subscription_months;
```

Check the signal exists before you build on it:

```sql
SELECT plan, channel, ROUND(AVG(CAST(is_churned AS INT)) FILTER (WHERE is_start_active), 3) AS monthly_logo_churn
FROM workspace.saas.account_months
GROUP BY ALL ORDER BY monthly_logo_churn DESC;
```

(Extend it as you like: plan upgrades, seats, support tickets. Document what you add.)

## Deliverables

**1. Metric definitions first** (`docs/metrics.md`): before writing any view, a table of 8–10 metrics. Each has its name, business definition, SQL logic, grain, owner, and **known caveats**.

| Metric | Definition | Logic | Caveats |
|---|---|---|---|
| MRR | Recurring revenue in the month | `SUM(mrr)` at month grain | Excludes one-off fees |
| Logo churn rate | Accounts lost / accounts at start of month | … | Only accounts with MRR > 0 at the start of the month count |
| Net revenue retention (NRR) | MRR from a cohort now / its MRR 12 months ago | … | Needs 12 months of history |
| … | | | |

**2. A metric view** (`workspace.saas.revenue_metrics`) with ≥8 measures, including ratios (churn rate, ARPA) and FILTER-based measures. Commit it to the repo.

**3. An executive dashboard** built only on the metric view:
- a KPI row (MRR, MoM growth, logo churn, ARPA)
- an MRR trend
- a **cohort retention heatmap** (signup month × months since signup)
- a breakdown by plan/region/channel
- a definitions box and "Data as of"

**4. A Genie space** with instructions, examples and a **benchmark of 20 questions**. Report accuracy before and after tuning, and list the 3 fixes that helped most.

**5. A written analysis** (`docs/analysis.md`, one page) answering: "Which segment should we focus retention efforts on, and why?" Use numbers from your dashboard, state your assumptions, and end with a recommendation and its expected impact. This is the deliverable that gets analysts promoted.

## Hints

- Cohort retention: use `months_since_signup` from `account_months`. Each cell = accounts with `mrr > 0` in that cell ÷ the cohort's size at month 0 (all accounts that signed up that month). Use the cohort size as the denominator, not the previous month's count, or the heatmap shows month-to-month survival instead of retention.
- Logo churn for a month = `COUNT_IF(is_churned) / COUNT_IF(is_start_active)`. NRR over a period = MRR today from accounts active at the start ÷ their MRR at the start (new accounts excluded).
- Churn rate denominators are where definitions go wrong. Use **accounts active at the start of the month**, not at the end.
- Validate every dashboard KPI against a direct SQL query and keep those queries in `tests/reconciliation.sql`.

## Put it in `03-specialization/` with

```text
03-specialization/
├── README.md               # problem, screenshots, Genie accuracy, link to analysis
├── sql/
│   ├── 01_generate.sql
│   ├── 02_metric_view.sql
│   └── tests/reconciliation.sql
├── genie/benchmark.md      # 20 questions + expected SQL + results
└── docs/
    ├── metrics.md
    └── analysis.md
```

> **Interview:** Analyst interviews nearly always include "a metric dropped 10% yesterday, what do you do?". Your answer:
> 1. Check the data first (freshness, pipeline failures, definition changes).
> 2. Then segment (which plan, region, channel moved).
> 3. Then look for external causes (holidays, releases, pricing).
> 4. Then quantify and recommend.
>
> This project gives you a concrete example to talk through.

```quiz
Q: What's the right denominator for a monthly logo churn rate?
- [x] Accounts active at the start of the month
- [ ] Accounts active at the end of the month
- [ ] All accounts ever created
> Using end-of-month accounts excludes the churned accounts from the denominator and inflates the rate.

Q: Why write the metric definitions table before building the metric view?
- [x] To agree definitions (and caveats) with stakeholders before numbers exist to argue about
- [ ] Metric views require a markdown file
- [ ] It makes the queries faster
> Definitions are business decisions. Code just implements them.
```

## Checklist
- [ ] Generate the SaaS data and document any extensions
- [ ] Write `docs/metrics.md` with 8–10 metric definitions and caveats
- [ ] Build the metric view with ≥8 measures and commit it
- [ ] Build the executive dashboard, including a cohort retention heatmap
- [ ] Build the Genie space with a 20-question benchmark, and report accuracy before and after
- [ ] Write a one-page analysis with a recommendation
- [ ] Reconcile every KPI in `tests/reconciliation.sql` and finish the README with screenshots
