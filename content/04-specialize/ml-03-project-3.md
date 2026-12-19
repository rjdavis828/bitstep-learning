---
id: p4-ml-project
title: "Project 3 (ML/AI): a production-grade model or GenAI app, with evaluation you can defend"
week: 12
minutes: 720
type: project
track: ml
---
**Goal:** one focused ML or GenAI project that goes past a notebook. It should cover data, then features or retrieval, then training or prompting, then the registry, then batch scoring or serving, then **evaluation and monitoring you can defend in an interview**. Pick **one** option and do it well.

## Option A: churn (or cancellation) prediction system

Extend the churn lessons into a system:
- Data: the churn generator (change the planted effects, add a feature source such as support tickets or plan changes), or a public labelled dataset you can justify.
- Point-in-time training set in SQL (or UC feature tables), label maturity respected, time-based split.
- Baseline + tuned model in MLflow with nested runs; test metrics reported once; slice and error analysis.
- Registered in UC with `champion`/`challenger`; a probability-returning pyfunc.
- Monthly scoring job (bundle-deployed) writing `churn_predictions` with `model_version`.
- Monitoring: PSI for 3+ features, score drift, matured-label precision@top-10% per model version, on a dashboard.
- Champion/challenger comparison notebook (or job) with a promotion rule.

## Option B: RAG assistant or tool-using agent

Extend the RAG/agent lessons into an app:
- Documents: a real public corpus you can redistribute (e.g. an open-source project's docs), or your own notes. Not the toy handbook.
- Header-aware chunking with metadata; Vector Search Delta Sync index; hybrid retrieval.
- Grounded generation with citations and refusals, **or** an agent with 2–3 read-only tools (retrieval + SQL lookup).
- Tracing on every call.
- An evaluation set of **30+ questions**: answerable, multi-fact, unanswerable, and adversarial (prompt injection). Report hit rate@k plus at least 3 judges.
- At least **two controlled iterations** (one change each) with a before/after table.
- A guardrails section (risks table) and token cost per question.

## Definition of done (both options)

| Area | Reviewers look for |
|---|---|
| Problem framing | A success metric chosen **before** building, tied to a business action |
| Baseline | A simple baseline everything is compared with |
| Evaluation | Honest split / eval set, test touched once, error analysis of 10+ failures |
| Reproducibility | Re-runs from a clean workspace with one bundle deploy; versions pinned |
| Code | Shared feature/retrieval code in a package with pytest tests in CI |
| Operations | Scheduled job or endpoint (torn down after the demo), with lineage (`model_version` / traces) |
| Monitoring | Drift or quality tracked over time, with a threshold and what you'd do when it's crossed |
| Honesty | A **model card** section: intended use, limits, data caveats, Free Edition limits |

## Suggested time plan (12 hours)

```mermaid
gantt
  dateFormat X
  axisFormat %s
  section Build
  Frame problem and metric        :0, 1
  Data and features or chunking   :1, 3
  Baseline                        :3, 4
  Iterate (2 controlled changes)  :4, 6
  section Ship
  Registry and job or app         :6, 8
  Monitoring and eval write-up    :8, 10
  README, model card, demo        :10, 12
```

## Put it in `03-specialization/` with

```text
03-specialization/
├── README.md              # problem, architecture, results table, model card, how to run, demo GIF
├── databricks.yml
├── resources/
├── src/
│   ├── <package>/         # features.py or retrieval.py, shared and tested
│   ├── train.py | build_index.py
│   ├── score.py | app.py
│   └── monitor.py
├── tests/
└── eval/
    ├── eval_set.jsonl or test_snapshot.sql
    └── results.md         # before/after tables
```

> **Interview:** Prepare a 5-minute walkthrough:
> 1. The problem and the metric, and why you chose that metric
> 2. The baseline
> 3. The one mistake you caught (leakage, stale index, label vs. probability)
> 4. The results table
> 5. How it runs in production and how you'd know it broke
>
> Expect "what would you do with more time?". Have three concrete answers.

```quiz
Q: Your test PR-AUC is 0.98 on a problem with a 3% base rate. What do you do first?
- [x] Hunt for leakage: check feature timestamps, the split, and any field filled in after the outcome
- [ ] Celebrate and deploy
- [ ] Add more features
> Suspiciously good results are bugs until proven otherwise.

Q: Which belongs in a model card? (choose all that apply)
- [x] Intended use and users
- [x] Known limitations and data caveats
- [x] Evaluation results, including slices
- [ ] Your hyperparameter search code
> Model cards tell consumers when, and when not, to trust the model.
```

## Checklist
- [ ] Choose Option A or B, and write the problem, success metric and baseline plan in the README first
- [ ] Build the data, features or chunking pipeline on Delta, with shared tested code
- [ ] Track experiments or iterations in MLflow, with a controlled before/after comparison
- [ ] Register the model (A) or log and trace the app (B)
- [ ] Deploy a scheduled job or endpoint via a bundle (tear endpoints down after the demo)
- [ ] Add monitoring (drift / matured labels) or a 30+ question evaluation with judges
- [ ] Write the results table, error analysis and model card, and record a 2-minute demo
