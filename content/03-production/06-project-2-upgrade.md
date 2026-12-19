---
id: p3-project
title: Project 2 upgrade: bundle, tests, CI and a performance write-up
week: 10
minutes: 600
type: project
---
This turns your flagship from "a pipeline I built" into **"a pipeline I'd trust in production"**, which is what separates a hire from a maybe. Everything below builds on the Phase 3 lessons. This page is the definition of done.

## Definition of done

```mermaid
flowchart LR
  subgraph GH["GitHub"]
    PR["PR: tests + bundle validate"] --> MAIN["main (protected)"]
  end
  MAIN -->|"CI deploy, concurrency-limited"| PROD["prod target: orders_* schemas, live schedule"]
  DEV["dev target: dev_you_orders_*"] -.->|"humans deploy here"| PR
  PROD --> JOB["orders_daily: generate → pipeline → quality gate (tested functions) → alert / snapshot"]
  JOB --> DASH["Dashboard + pipeline health"]
```

| Area | Done means |
|---|---|
| Code | No hard-coded catalog/schema/path anywhere; everything parameterized |
| Bundle | `databricks.yml` with `dev` and `prod`; schemas, volume, pipeline and job as resources; validates clean |
| Tests | `src/lakehouse/` package with ≥5 pytest tests (NULL, empty, duplicate, out-of-order cases); the quality gate imports the tested functions |
| CI/CD | PRs run tests + validate; merges deploy prod with `--auto-approve` under a concurrency group; `main` protected |
| Performance | One real before/after measurement with bytes read / files pruned |
| Governance | Access design table; a masked PII column; lineage screenshot |
| Docs | README sections below, filled with **numbers** |

## What to add to the README

```markdown
[![ci](https://github.com/<you>/databricks-portfolio/actions/workflows/ci.yml/badge.svg)](…)

## How it's deployed
Databricks Asset Bundle with `dev` (per-developer, prefixed, paused schedules) and `prod`
targets. GitHub Actions runs pytest and `bundle validate` on every PR and deploys `prod`
on merge to `main`. Prod is simulated on Free Edition (runs as me); in a company it would
`run_as` a service principal authenticated with GitHub OIDC.

## Testing
- Unit: N pytest tests on `src/lakehouse/` (validation rules, dedupe with out-of-order events, quality checks)
- Data: 4 expectations + quarantine; quality gate (grain, reconciliation, freshness) on every run
- Integration: deploy + run in dev before merging (optional step in CI)

## Performance
| Change | Before | After |
|---|---|---|
| Liquid clustering on `customer_id` (test table, 30M rows) | 46 files / 412 MB read | 2 files / 18 MB read |

## Governance
| Group | bronze | silver | gold |
|---|---|---|---|
| analysts | – | – | SELECT |
Email masked for non-PII readers; tables tagged by domain; lineage screenshot below.

## Decisions & trade-offs
- Materialized views for gold because orders change status after landing
- SQL pipeline + Python package: validation rules mirrored in tests (trade-off explained)
- …

## How to run it
1. `databricks auth login --host <your-workspace>`
2. `databricks bundle deploy -t dev`
3. `databricks bundle run -t dev orders_daily`
```

(The numbers in the example table are illustrative. Use your own measurements.)

## What interviewers notice

- A **green CI badge** at the top of the README.
- **Numbers** in the performance and data-quality sections, not adjectives.
- A **"How to run it"** a stranger can actually follow. Ask a friend to try it.
- A short **Decisions & trade-offs** list, which shows judgment, not just tool usage.
- **Honesty about limits:** "prod is simulated on Free Edition" reads as maturity, not weakness.

> **Interview:** Be ready for: "Walk me through what happens when you merge a PR." Answer:
> 1. CI runs unit tests and validates the bundle.
> 2. On merge, a concurrency-limited job deploys the prod target.
> 3. The next scheduled run uses the new code.
> 4. The quality gate stops bad data from reaching the dashboard.
> 5. A rollback is a `git revert`, plus a Delta `RESTORE` if data was affected.

```quiz
Q: A teammate asks why your quality gate imports `lakehouse.quality` instead of having the checks inline. Best answer?
- [x] The same functions are unit-tested in CI, so production runs exactly the tested code
- [ ] Notebooks can't contain functions
- [ ] Imports run faster
> Tested code in production, not a copy, is the point of extracting logic.

Q: How do you roll back a bad prod deploy in this setup?
- [ ] Edit the job in the UI back to the old version
- [x] Revert the commit on main (CI redeploys the previous version) and RESTORE affected tables if data changed
- [ ] Delete the bundle
> Git is the source of truth for code; Delta time travel covers data.
```

## Checklist
- [ ] The whole flagship deploys from `databricks.yml` with `dev` and `prod` targets
- [ ] No hard-coded catalog, schema or path remains in pipeline SQL or notebooks
- [ ] Transformations and checks live in `src/lakehouse/` with pytest coverage
- [ ] GitHub Actions runs tests and validate on PRs and deploys `prod` on merge to `main`
- [ ] The README has a Performance section with real before/after numbers
- [ ] The README has a Governance section with the access design table
- [ ] The README has Decisions & trade-offs and a "How to run it" section a stranger could follow
