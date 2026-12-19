---
id: p2-project
title: Project 2 (flagship): End-to-end lakehouse pipeline
week: 8
minutes: 900
type: project
workspace: Jobs & Pipelines=/jobs; Catalog=/explore/data
---
This is **the project you'll talk about most in interviews**. Every Phase 2 lesson added a piece; this lesson makes sure it's complete, tested and documented. Phase 3 then upgrades it with bundles, tests and CI/CD.

## What you've built

```mermaid
flowchart LR
  G["generate_orders"] --> V["UC volume: landing/orders, customers, products"]
  subgraph P["orders_pipeline (Lakeflow declarative)"]
    V --> B1[("bronze.orders_raw")]
    V --> B2[("bronze.customers_cdc")]
    B1 --> S1[("silver.orders_valid")]
    B1 --> Q[("silver.orders_quarantine")]
    S1 -->|"AUTO CDC SCD1"| S2[("silver.orders")]
    B2 -->|"AUTO CDC SCD2"| S3[("silver.customers_history")]
    V --> S4[("silver.products")]
    S2 --> F[("gold.fact_orders")]
    S3 --> DC[("gold.dim_customer")]
    S4 --> DP[("gold.dim_product")]
    DD[("gold.dim_date")] --> F
    DC --> F
    DP --> F
    F --> R[("gold.daily_revenue")]
  end
  R --> DASH["AI/BI dashboard"]
  F --> DASH
  Q --> DASH
  J["Job orders_daily: generate → pipeline (retries) → quality gate → if quarantine > 5% alert → snapshot"] -.-> P
```

## Requirements

| Area | Minimum | Stand-out |
|---|---|---|
| Source | The messy generator (orders, CDC customers, products) | A real public dataset or API too, landed into a volume. Free Edition limits outbound internet, so download it outside and upload it if needed |
| Ingestion | Auto Loader / `read_files` into bronze, protected from full refresh | Schema evolution demonstrated and documented; `_rescued_data` monitored |
| Silver | Typed, ≥4 expectations, quarantine with reasons, dedupe + status updates via AUTO CDC | A short write-up of why SCD1 for orders and SCD2 for customers |
| Gold | Star schema: `fact_orders`, `dim_customer` (SCD2), `dim_product`, `dim_date`, `daily_revenue` | Model tests (grain, reconciliation, unknown members) automated in the quality gate |
| Orchestration | Scheduled job with a quality gate and failure notification | If/else on quarantine rate, idempotent snapshot task, a For-each backfill job |
| Serving | AI/BI dashboard with correct AOV | A pipeline-health page; published with a definitions note |
| Docs | README + architecture diagram | "What broke and how I fixed it", design decisions, and cost/runtime numbers |

## Final verification

Run through these before you call it done. Each one is a question an interviewer could ask.

```sql
-- every layer has data and the counts make sense
SELECT 'bronze.orders_raw' AS t, COUNT(*) FROM workspace.bronze.orders_raw
UNION ALL SELECT 'silver.orders_valid', COUNT(*) FROM workspace.silver.orders_valid
UNION ALL SELECT 'silver.orders_quarantine', COUNT(*) FROM workspace.silver.orders_quarantine
UNION ALL SELECT 'silver.orders', COUNT(*) FROM workspace.silver.orders
UNION ALL SELECT 'silver.customers_history', COUNT(*) FROM workspace.silver.customers_history
UNION ALL SELECT 'gold.fact_orders', COUNT(*) FROM workspace.gold.fact_orders;

-- raw = valid + quarantined (every record accounted for)
SELECT (SELECT COUNT(*) FROM workspace.bronze.orders_raw) AS raw,
       (SELECT COUNT(*) FROM workspace.silver.orders_valid) + (SELECT COUNT(*) FROM workspace.silver.orders_quarantine) AS valid_plus_quarantined;

-- an order's journey: pick one with several status events
SELECT order_id, status, updated_ts FROM workspace.silver.orders_valid
WHERE order_id = (SELECT order_id FROM workspace.silver.orders_valid GROUP BY 1 HAVING COUNT(*) >= 3 LIMIT 1)
ORDER BY updated_ts;
```

`raw` and `valid_plus_quarantined` **must be equal**: every row is either valid or quarantined (once, with its first failing reason), and warn-only rules don't move rows. If they differ, you have a bug, for example a quarantine predicate that doesn't exactly mirror a `DROP ROW` expectation, or NULL handling that lets a row fall through both. Finding and explaining it is exactly the skill being tested.

Then test **idempotency**: run the job twice in a row with the job parameter `batches = 0` (the generator then writes nothing new). Every count above should be identical after the second run.

## Repo layout

```text
02-lakehouse-pipeline/
├── README.md
├── docs/
│   ├── architecture.png          # export the diagram you drew
│   └── dashboard.png
├── sql/
│   └── setup.sql                 # schemas and volumes
├── src/
│   ├── generate_orders.py        # notebook source (exported from the Git folder)
│   ├── quality_check.py
│   ├── quarantine_alert.py
│   ├── status_snapshot.py
│   └── pipeline/
│       ├── 01_orders.sql
│       ├── 02_customers.sql
│       └── 03_gold.sql
├── jobs/orders_daily.yml         # the job's YAML from "View as code"
└── (Phase 3 adds: databricks.yml, resources/, tests/, .github/workflows/)
```

Work in your Git folder and commit from there. To export a whole folder of notebooks from the workspace instead, use the CLI: `databricks workspace export-dir /Workspace/Users/<you>/02-lakehouse-pipeline ./02-lakehouse-pipeline`.

## README template

```markdown
# Orders Lakehouse: end-to-end pipeline on Databricks

**What it does:** ingests messy e-commerce orders and a customer CDC feed, validates and
deduplicates them, keeps full customer history (SCD2), and serves a star schema and dashboard.
Runs daily as a Lakeflow Job with a data-quality gate.

**Stack:** Databricks Free Edition (serverless) · Lakeflow Declarative Pipelines · Auto Loader ·
Delta Lake · Unity Catalog · Lakeflow Jobs · AI/BI dashboards

## Architecture
![architecture](docs/architecture.png)

## Data model
| Table | Grain | Type | Notes |
|---|---|---|---|
| silver.orders | order_id | SCD1 via AUTO CDC | latest status; dedupes re-sends; out-of-order safe |
| silver.customers_history | customer version | SCD2 via AUTO CDC | history on city, tier; deletes close versions |
| gold.fact_orders | order_id | MV | point-in-time customer version; gross vs net |
| … | | | |

## Data quality
- 4 expectations on silver (drop) + 1 warning; rejected rows kept in `orders_quarantine` with reasons
- Quality gate checks grain, reconciliation silver↔gold↔aggregate, freshness
- Typical quarantine rate: ~3% (missing customer, negative quantity)

## Design decisions
- Materialized views for gold because orders change status after landing
- `pipelines.reset.allowed = false` on bronze
- Hash surrogate keys + unknown members (-1)

## What broke and how I fixed it
1. …

## Run it yourself
1. Create schemas/volumes (`sql/setup.sql`: the `CREATE SCHEMA`/`CREATE VOLUME` statements from the Auto Loader lesson) 2. Run generate_orders 3. Create the pipeline from src/pipeline 4. …
```

> **Interview:** Practise a **2-minute walkthrough** of this project with the architecture diagram on screen:
> 1. **Problem:** messy orders, changing customers.
> 2. **Layers** and why each exists.
> 3. **Two hard parts you solved:** dedupe + out-of-order status updates with AUTO CDC; point-in-time customer joins.
> 4. **How you know it's correct:** the quality gate and reconciliation.
> 5. **What you'd do next:** CI/CD, which Phase 3 adds.
>
> Record yourself once. Most people discover they talk too long about tools and too little about decisions.

```quiz
Q: An interviewer asks: "How do you know your gold numbers are right?" Which answer is strongest?
- [ ] "I checked the dashboard and it looked reasonable"
- [x] "An automated quality gate checks grain, reconciles row counts and revenue across silver, fact and aggregate, and fails the job before consumers see bad data"
- [ ] "Delta Lake guarantees correctness"
> Delta guarantees transactional consistency, not business correctness. Reconciliation and tests do that.

Q: Why does the project use SCD1 for orders but SCD2 for customers?
- [x] Only the latest order status matters for the fact; customer attributes must be known as of each order date
- [ ] SCD2 is too slow for orders
- [ ] AUTO CDC only supports SCD2 for customers
> Choose the SCD type per entity based on the questions the business asks.
```

## Checklist
- [ ] All three pipeline files are in your Git folder and the pipeline runs end to end
- [ ] The `orders_daily` job runs on schedule with the quality gate passing
- [ ] Run the final verification queries and explain every number
- [ ] Prove idempotency: re-run without new data and confirm counts don't change
- [ ] Serve the gold layer in an AI/BI dashboard with a pipeline-health page
- [ ] Commit all code to `02-lakehouse-pipeline/` and write README v1 with an architecture diagram
- [ ] Write down one thing that broke and how you fixed it
- [ ] Record a 2-minute walkthrough and watch it back
