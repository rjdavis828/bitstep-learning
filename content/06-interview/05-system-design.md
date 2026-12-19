---
id: int-design
title: "Data system design interviews: a framework and four worked designs"
week: 13
minutes: 180
type: interview
---
"Design a pipeline that…" is common for mid-level roles and increasingly for juniors. Interviewers don't want a perfect answer. They want to see you **clarify requirements, make trade-offs out loud, and cover reliability**. A framework keeps you from freezing.

## The framework (about 35 minutes)

```mermaid
flowchart LR
  R["1 Requirements (5 min): users, questions, freshness, volume, history"] --> S["2 Sources and ingestion (5 min)"]
  S --> M["3 Storage and modelling (8 min): medallion, grain, SCD, keys"]
  M --> P["4 Processing (7 min): batch vs. streaming, incremental, idempotency"]
  P --> O["5 Operations (7 min): quality, orchestration, monitoring, CI/CD, governance"]
  O --> T["6 Trade-offs and scale (3 min)"]
```

**1. Requirements.** Ask before drawing anything:
- Who uses it and for what decision?
- How fresh does it need to be (seconds, minutes, daily)?
- What volume, now and in two years?
- Do we need history (SCD2), or current state only?
- Any PII or compliance requirements?
- What's the SLA?

Write the answers in a corner of the whiteboard: they justify every later choice.

**2. Sources and ingestion.** For each source: format, delivery (files, CDC, API, stream), volume, ordering and duplicates. Choose the ingestion tool and say why: Auto Loader, Lakeflow Connect, Kafka + Structured Streaming, or Federation.

**3. Storage and modelling:**
- bronze (raw, append-only, replayable) → silver (clean, typed, deduped, conformed) → gold (star schema or aggregates)
- **state the grain of every gold table**
- SCD type for dimensions
- clustering keys from the query patterns

**4. Processing:**
- incremental everywhere (streaming tables, MVs, MERGE)
- triggers (`availableNow` on a schedule vs. continuous)
- late data (watermarks, reprocessing windows)
- idempotency (MERGE keys, `replaceWhere`, checkpoints)

**5. Operations:**
- expectations + quarantine; orchestration (jobs, dependencies, retries)
- monitoring (freshness, volume, quality alerts)
- CI/CD (bundles, tests); governance (UC grants, masks, lineage)
- cost (serverless, schedules, incremental)

**6. Trade-offs and scale:** what breaks at 100×, and what you'd do first.

> **Tip:** **Narrate your trade-offs:** "I'd start with hourly `availableNow` instead of continuous streaming, because the requirement is 1-hour freshness and it costs far less. If they later need minutes, it's the same code with a different trigger." That one sentence shows judgment, cost awareness and knowledge of the platform.

## Worked design 1: e-commerce analytics platform

**Prompt:** "Design a data platform for an e-commerce company: orders from the app database, clickstream events, and a product catalog. Executives want daily dashboards; marketing wants customer segments."

**Clarify:** daily freshness for dashboards (by 7 a.m.), hourly would be nice; 5M orders/day at peak; customer attributes change (need history for segment analysis); PII (emails, addresses).

```mermaid
flowchart LR
  DB["App DB (Postgres)"] -->|"CDC: Lakeflow Connect / Debezium→Kafka"| B1["bronze.orders_cdc"]
  CS["Clickstream (Kafka)"] -->|"Structured Streaming"| B2["bronze.events (VARIANT)"]
  PC["Catalog export (daily CSV)"] -->|"Auto Loader"| B3["bronze.products"]
  B1 -->|"AUTO CDC SCD1"| S1["silver.orders"]
  B1 -->|"AUTO CDC SCD2"| S2["silver.customers_history"]
  B2 -->|"dedupe by event_id, watermark"| S3["silver.events"]
  B3 --> S4["silver.products"]
  S1 --> F["gold.fact_orders (grain: order line)"]
  S2 --> DC["gold.dim_customer (SCD2)"]
  S4 --> DP["gold.dim_product"]
  S3 --> FS["gold.fact_sessions"]
  F --> MV["metric view → dashboards, Genie"]
  DC --> MV
```

**Key points to say:**
- CDC, not nightly full dumps: less load on the app DB, and it captures deletes and updates.
- Bronze keeps raw CDC and events for **replay**; `pipelines.reset.allowed = false` protects it.
- **Point-in-time join** of facts to the SCD2 customer dimension for segment analysis.
- Clustering: `fact_orders` by `order_date`; events by `event_date`, `user_id`.
- PII: emails masked by column mask; analysts get gold only.
- Ops: one declarative pipeline per domain, jobs for orchestration, a freshness SLO alert at 06:30, quality gate before the dashboard refresh, bundles + CI.
- **At 100×:** events become the biggest cost, so pre-aggregate sessions, set retention on raw events, and watch Kafka retention vs. lag.

## Worked design 2: near-real-time fraud features

**Prompt:** "Card transactions arrive via Kafka (~20k/s). The fraud model needs features like '# transactions for this card in the last 10 minutes' within seconds."

**Clarify:** latency target (seconds), exactly-once for features, model serving location, how far back history goes.

- Ingestion: Structured Streaming from Kafka (continuous or short trigger, **classic or dedicated compute** if serverless triggers don't meet latency), keeping topic/partition/offset in bronze.
- Features: windowed aggregations by `card_id` with **watermarks**, written to a feature table; online serving via an online feature store or a low-latency lookup (the model endpoint looks up features at request time).
- Training uses the **same feature definitions** computed historically with point-in-time joins, so there's no skew.
- Reliability: checkpoint per stream; monitor lag vs. Kafka retention; state store size; alert on processing rate < input rate.
- Trade-off: true sub-second needs → specialized stream processing; Databricks handles seconds-level latency with Structured Streaming (and real-time mode where available).

## Worked design 3: migrate a legacy warehouse

**Prompt:** "We have 300 nightly SQL Server stored procedures feeding reports. Plan a migration to Databricks."

- **Inventory and prioritize:** lineage of procs → reports; usage (kill unused reports first); group by domain.
- **Land data:** Lakeflow Connect / CDC or Federation for initial access; bronze copies of source tables.
- **Translate logic** domain by domain into silver/gold (SQL in pipelines). Don't lift-and-shift procedural loops: rewrite set-based.
- **Validate:** run old and new in parallel; reconcile row counts and key metrics per day (automated diff queries) until they match for N days; then switch reports.
- **Govern:** Unity Catalog structure, groups, masks from day one; bundles + CI for every migrated domain.
- **Risks:** hidden business logic in procs, time-zone and rounding differences, report owners' trust. Mitigate with parallel runs and published reconciliation results.

## Worked design 4: a RAG assistant over internal docs (ML/AI track)

**Prompt:** "Build an assistant that answers employees' questions from 50k Confluence pages, respecting page permissions."

- **Ingestion:** connector or API export → bronze (raw HTML/JSON) → parse and clean → header-aware chunks with metadata (space, page id, ACL groups, updated_at) in Delta with CDF.
- **Index:** Vector Search Delta Sync index (TRIGGERED nightly, or CONTINUOUS if freshness demands it); hybrid search.
- **Permissions:** store allowed groups per chunk and **filter retrieval** by the user's groups (or per-user credentials). Never retrieve what the user can't read.
- **Generation:** a pinned model version, grounded prompt with citations and refusals, `temperature=0`, injection defences.
- **Evaluation:** curated eval set (answerable, unanswerable, permission-sensitive), hit rate@k, judges, human review; re-run on every change.
- **Ops:** tracing, feedback collection, cost per query, AI Gateway rate limits, monitoring of refusal rate and latency.

## Questions interviewers use to push you

| Push | Strong answer covers |
|---|---|
| "What if a source sends duplicates?" | Idempotent ingestion, dedupe keys in silver, MERGE |
| "What if data arrives late?" | Watermarks, reprocessing windows, MVs, "complete through" |
| "How do you know it's correct?" | Expectations, reconciliation, grain tests, quality gate |
| "How do you deploy changes?" | PRs, tests, bundles, CI, service principals |
| "It's too slow / too expensive" | Profile first; incremental; clustering; right-size schedules |
| "A column is renamed upstream" | Contracts, schema evolution mode, alerts, lineage-based impact analysis |
| "How would you backfill 2 years?" | Batch in chunks (For each over months), idempotent writes, cost estimate, off-peak, validate per chunk |

> **On the job:** System design is also your actual job. Every non-trivial ticket deserves a 10-minute version of this framework, written in a design doc before you build. Teams love engineers who do this unprompted.

```quiz
Q: What should you do first in a data system design interview?
- [x] Clarify requirements: users, freshness, volume, history, compliance
- [ ] Draw the medallion architecture
- [ ] Pick the streaming framework
> Requirements justify every later choice. Skipping them is the most common mistake.

Q: The requirement is "dashboards updated hourly". Which processing choice is most sensible?
- [x] Incremental processing triggered hourly (e.g. availableNow), not continuous streaming
- [ ] Continuous streaming with 1-second triggers
- [ ] Full recompute of all history every hour
> Match latency to the requirement. Incremental + scheduled gets freshness without always-on cost.

Q: How do you validate a warehouse migration?
- [x] Run old and new in parallel and reconcile counts and key metrics automatically until they match
- [ ] Ask users if the new reports look right
- [ ] Compare table schemas
> Parallel runs with automated reconciliation build trust and catch hidden logic.
```

## Checklist
- [ ] Learn the six-step framework and draw it from memory
- [ ] Talk through worked design 1 out loud in 30 minutes, without notes
- [ ] Do worked design 2 or 4 (matching your track) the same way
- [ ] Design one new system yourself, e.g. "IoT sensor analytics for 10k factories", and write it up
- [ ] Practise answering three of the push questions
