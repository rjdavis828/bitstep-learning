---
id: w0-welcome
title: Welcome: how this plan works
week: 0
minutes: 20
type: setup
---
This plan takes you from zero to **job-ready** on Databricks. The core skills take about **12 weeks at 8–10 hours a week**. Phases 5 and 6 (on-the-job skills, certification and your job search) add about 4 more, and many people overlap them with applications. It's built around one rule: **every phase ends with something you can show.** Interviewers care far more about a working, documented project than about a list of courses.

## The route

```mermaid
flowchart LR
  W0["Week 0 Setup"] --> P1["Phase 1 Foundations: Spark, SQL, Delta, Unity Catalog → Project 1"]
  P1 --> P2["Phase 2 Data engineering: the flagship pipeline → Project 2"]
  P2 --> P3["Phase 3 Production: Git, bundles, tests, CI/CD, performance, governance"]
  P3 --> P4["Phase 4 Specialize: DE / Analyst / ML → Project 3"]
  P4 --> P5["Phase 5 On the job: tickets, debugging, observability, capstone sprint"]
  P5 --> P6["Phase 6 Certify and launch"]
```

Interview prep runs **alongside** every phase: do a few practice problems each week, not all at the end.

**How lessons are built:**
- **Diagrams** animate the flow of data.
- **Interactive widgets** (marked *Interactive*) let you poke at concepts like the Delta log, shuffles, MERGE or SCD2 until they click.
- **Quizzes** check understanding. Your score is tracked on the Overview.
- **Callouts** flag what matters at work:
  - **On the job** explains how it's done in companies.
  - **Common mistake** is what juniors get wrong.
  - **Interview** is what you'll be asked.
  - **Free Edition** covers limits of your free workspace.

You can turn animations off in Settings.

## How to use this app

- **Left:** training material. Read a lesson, then do it.
- **Right:** your real Databricks workspace. Sign in once and the app keeps you signed in.
- **Code blocks** have a **Copy** button. **Paste into Databricks** pastes straight into whichever notebook cell or SQL editor you last clicked in the right pane.
- Links marked ↗ that say things like [open the Catalog](ws:/explore/data) open that part of your workspace in the right pane.
- Each lesson ends with a **Checklist**. Ticking items is how your progress is tracked. The Overview shows your pace against your start date, your streak, and what's next.
- Use **Material / Split / Databricks** in the top bar when you need more room. Drag the divider to resize, and double-click it to reset.

## Pick a target role

The role decides what you study and build in Phase 4. Phases 1–3 and 5 are shared by everyone, because every Databricks role needs pipelines, SQL, Delta and production habits. Set it with **Track** in the top bar. You can change it later.

| Track | What you'll do most | Phase 4 focus |
|---|---|---|
| **Data Engineer** | Pipelines, Delta Lake, orchestration. This is the most common Databricks role. | Advanced streaming and change data feed, cost engineering, and a SaaS subscription lakehouse project |
| **Analytics Engineer / Analyst** | SQL, modeling, dashboards | Metric views, Genie spaces with measured accuracy, and a self-serve analytics product |
| **ML / AI Engineer** | MLflow, model serving, RAG and agents | MLflow and the registry, point-in-time features, MLOps and monitoring, RAG, agents and AI Functions |

## A weekly rhythm that works

- **2 sessions** reading lessons and running the examples.
- **2 sessions** building your project.
- **1 short session** writing: notes, README updates, a paragraph about what broke.

The writing session is the one people skip, and it's the one that makes interviews easy.

> **Tip:** The "Your notes" box under every lesson is saved automatically. Use it for things you'd want to say in an interview.

## Checklist
- [ ] Pick your track in the top bar (Data Engineer, Analyst, or ML/AI)
- [ ] Set your start date in Settings (gear icon) so the app can track your pace
- [ ] Block 8–10 hours a week in your calendar for the next 12 weeks
- [ ] Skim the Overview to see all phases and the three portfolio projects
