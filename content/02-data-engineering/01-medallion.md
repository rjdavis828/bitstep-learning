---
id: p2-medallion
title: Medallion architecture and your flagship pipeline's design
week: 5
minutes: 75
type: lesson
workspace: Catalog=/explore/data; SQL editor=/sql/editor
---
Phase 2 builds **Project 2**: one end-to-end pipeline you'll extend in Phase 3 and talk about in every interview. This lesson is the design. Each later lesson adds one piece to the **same** pipeline, so you finish with a single, coherent system, not a pile of exercises.

## The medallion architecture

The **medallion architecture** organizes a lakehouse into layers of increasing quality:

| Layer | Contains | Rules |
|---|---|---|
| **Bronze** | Raw data as it arrived, plus metadata (`_ingested_at`, `_source_file`) | Append-only. Never "fix" anything here. Keep every field, including ones you don't use yet. |
| **Silver** | Cleaned, typed, deduplicated, conformed records | Data-quality rules. One row per real-world entity or event. Bad rows go to **quarantine** with a reason. |
| **Gold** | Business-level tables: star schemas, aggregates, features | Shaped for consumers (dashboards, ML, apps), with business names and definitions |

Step through how records move through the layers:

```viz
medallion
```

**Why bother with bronze?** You can always **replay** silver and gold from bronze when you find a bug, change a rule, or need a new column. Without it, you'd have to re-extract from the source, which may no longer have the data. Bronze is your insurance policy.

**Why bother with silver?** It's the **single cleaned version** of each entity. Five gold tables that all need clean orders read silver, instead of re-implementing the cleaning five times (and getting five different answers).

> **Note:** The names are a convention, not a law. Some companies use `raw / staged / curated`, or `landing / conformed / mart`. Some add a "platinum" layer, or split silver into "cleaned" and "conformed". What matters is the principle: **raw is preserved, quality increases layer by layer, and consumers read only the top**.

## Your flagship: a synthetic e-commerce business

You'll build the data platform for a small online shop. A generator notebook (next lesson) produces realistic, **messy** data every time it runs:

| Feed | Arrives as | Mess it contains |
|---|---|---|
| **Orders** | JSON files, one per batch | Missing customer IDs, negative quantities, **duplicate deliveries** of the same records, **status updates** for earlier orders (placed → shipped → delivered/returned, or cancelled) |
| **Customers** | JSON change feed (CDC): INSERT / UPDATE / DELETE | Customers move cities, change tiers, and close accounts, so history matters |
| **Products** | One CSV reference file | Static lookup |

This is the shape of most real business data: an **event-like fact stream** plus **slowly changing reference data**.

## The target architecture

```mermaid
flowchart LR
  G["generate_orders notebook"] --> LO["landing/orders/*.json"]
  G --> LC["landing/customers/*.json (CDC)"]
  G --> LP["landing/products/products.csv"]
  subgraph PIPE["Lakeflow declarative pipeline: orders_pipeline"]
    LO --> BO[("bronze.orders_raw")]
    LC --> BC[("bronze.customers_cdc")]
    BO --> OV[("silver.orders_valid")]
    BO --> OQ[("silver.orders_quarantine")]
    OV -->|"AUTO CDC SCD1: dedupe + status updates"| SO[("silver.orders")]
    BC -->|"AUTO CDC SCD2"| SCH[("silver.customers_history")]
    LP --> SP[("silver.products")]
    SO --> FO[("gold.fact_orders")]
    SCH --> DC[("gold.dim_customer")]
    SP --> DP[("gold.dim_product")]
    DD[("gold.dim_date")] --> FO
    DC --> FO
    DP --> FO
    FO --> DR[("gold.daily_revenue")]
  end
  DR --> DASH["AI/BI dashboard"]
  FO --> DASH
  J["Lakeflow Job: generate → pipeline → quality gate"] -.-> G
  J -.-> PIPE
```

| Lesson | Adds |
|---|---|
| Auto Loader | The generator; incremental ingestion mechanics (lab) |
| Streaming | Checkpoints, watermarks, `foreachBatch` + `MERGE` (lab) |
| Declarative pipelines | **The real pipeline**: bronze, silver orders, quarantine |
| SCDs | Customers CDC → SCD Type 2 history |
| Dimensional modeling | Gold star schema + `daily_revenue` |
| Jobs | Orchestration, retries, repair runs, backfills, the quality gate |
| Dashboards | The consumer-facing layer |
| Project 2 | Putting it together, README, architecture diagram |

> **Note:** The Auto Loader and Streaming lessons build hand-written streams in a separate **`stream_lab`** schema. That's on purpose: you learn the mechanics (checkpoints, triggers, `MERGE` in streams) by hand once. The **flagship** tables in `bronze`/`silver`/`gold` are then built by the declarative pipeline, which manages those mechanics for you. On the job you'll see both styles.

## Set up the layers

```sql
CREATE SCHEMA IF NOT EXISTS workspace.bronze COMMENT 'Raw, append-only, as landed';
CREATE SCHEMA IF NOT EXISTS workspace.silver COMMENT 'Cleaned, typed, deduplicated, conformed';
CREATE SCHEMA IF NOT EXISTS workspace.gold   COMMENT 'Business-ready star schema and aggregates';
CREATE SCHEMA IF NOT EXISTS workspace.stream_lab COMMENT 'Hand-built streaming exercises';

CREATE VOLUME IF NOT EXISTS workspace.bronze.landing     COMMENT 'Source files land here';
CREATE VOLUME IF NOT EXISTS workspace.stream_lab.checkpoints COMMENT 'Checkpoints for lab streams';
```

## Design rules worth writing down

1. **Bronze is append-only and lossless.** Keep raw types (or VARIANT), add `_ingested_at` and `_source_file`, and never filter.
2. **Silver has a declared grain and key.** For example, `silver.orders` has one row per `order_id`, with the latest status.
3. **Bad data is quarantined, not deleted.** Every dropped row is countable and explainable.
4. **Gold has business names.** `revenue_usd`, not `amt`. `is_current`, not `flg`.
5. **Every table has a comment** with its grain, source and refresh cadence.
6. **Everything is re-runnable.** Running a step twice gives the same result (idempotency). You'll test this explicitly.

> **On the job:** In design reviews you'll be asked "what's the grain of this table?" and "what happens if this job runs twice?". If you can answer both for every table in your flagship, you're ahead of most junior candidates.

> **Free Edition:** You can have **one active pipeline per type** and up to **5 concurrent job tasks**. The flagship is designed as a single pipeline plus one job, so it fits.

```quiz
Q: A data-quality rule changed and three months of silver data are now wrong. What lets you fix it without asking the source system for the data again?
- [x] Bronze keeps the raw data, so silver and gold can be replayed
- [ ] Time travel on silver
- [ ] The gold layer
- [ ] The checkpoint
> Bronze is the replay buffer. Time travel only restores old versions of the wrong data.

Q: Where should rows that fail validation go?
- [ ] Deleted in bronze
- [ ] Silently dropped in silver
- [x] A quarantine table with the failure reason, so they're countable and fixable
- [ ] Gold, flagged
> Silently dropping data hides problems. Quarantine makes data quality visible and lets you reprocess after fixes.

Q: What does "grain" mean for a table?
- [ ] Its file size
- [x] What one row represents, e.g. one row per order
- [ ] The clustering key
- [ ] The refresh frequency
> Grain is the first question in any modeling discussion. Mixed grains cause double counting.
```

## Checklist
- [ ] Create the `bronze`, `silver`, `gold` and `stream_lab` schemas and the two volumes
- [ ] Draw the target architecture in your own words (paper or a diagram tool)
- [ ] Write the grain and key of each planned silver and gold table in your notes
- [ ] Write down 3 data-quality rules your silver layer will enforce
