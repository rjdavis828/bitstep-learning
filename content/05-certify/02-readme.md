---
id: p5-readme
title: Portfolio READMEs and architecture diagrams
week: 15
minutes: 240
type: lesson
---
A hiring manager gives your repo about **90 seconds**. The README has to tell them, in that time:
- what problem you solved
- how it's built
- that it actually runs

## Project README template

```markdown
# <Project name>

![ci](<badge url>)

**Problem.** One or two sentences on the business question.
**Result.** The headline number or outcome.

## Architecture
![architecture](docs/architecture.png)

## Tech stack
Databricks (serverless) · Delta Lake · Unity Catalog · Lakeflow Declarative Pipelines ·
Lakeflow Jobs · Asset Bundles · GitHub Actions · pytest

## How to run it
1. …
2. …

## Key decisions & trade-offs
- Chose X over Y because …
- …

## What broke and how I fixed it
…

## Screenshots
Pipeline graph · dashboard · lineage
```

## Diagrams

GitHub renders **Mermaid** natively, so a diagram can live as text in the README:

~~~text
```mermaid
flowchart LR
  gen[Generator] --> vol[(UC volume)]
  vol -->|Auto Loader| bronze[bronze.orders_raw]
  bronze --> silver[silver.orders]
  silver --> fact[gold.fact_orders]
  silver --> dim[gold.dim_customer SCD2]
  fact --> dash[AI/BI dashboard]
```
~~~

For something prettier, use Excalidraw or draw.io and commit the PNG to `docs/`.

## A README review rubric

Score each project README before you publish it. Anything below 2 gets fixed.

| Criterion | 0 | 1 | 2 |
|---|---|---|---|
| Problem and result in the first 3 lines | Missing | Vague | Specific, with a number |
| Architecture diagram | None | Present but cryptic | Clear, matches the code |
| How to run it | Missing | Steps that skip things | A stranger succeeded |
| Evidence | None | Screenshots | Screenshots **plus** numbers (tests, data quality, performance, cost) |
| Decisions & trade-offs | None | Lists tools | Explains **why**, with alternatives considered |
| Honesty | Overclaims | | States limits (e.g. Free Edition, simulated prod) |

## The top-level portfolio README

Keep it short: who you are and what role you're targeting, then one line and one screenshot per project with a link, then your certification badge and how to contact you.

```markdown
# Alex Rivera: Data Engineer (Databricks, Spark, SQL)

Certified Databricks Data Engineer Associate · building production-style lakehouse pipelines.

| Project | What it shows |
|---|---|
| [Lakehouse orders pipeline](02-lakehouse-pipeline/) ![ci](badge) | Auto Loader → declarative pipeline (SCD2, expectations) → star schema; bundles, pytest, CI/CD |
| [Subscription analytics](03-specialization/) | CDC with deletes, VARIANT events, MRR movements, cost write-up |
| [NYC taxi analysis](01-exploratory-analysis/) | Data quality rules, reconciliation, Delta fundamentals |

📫 linkedin.com/in/… · email
```

## Checklist
- [ ] Every project README has problem, architecture, stack, how to run, decisions and screenshots
- [ ] Every project has an architecture diagram
- [ ] The top-level README links all three projects with one-line summaries
- [ ] Someone else followed "How to run it" without asking you questions
