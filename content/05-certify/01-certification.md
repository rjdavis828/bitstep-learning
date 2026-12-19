---
id: p5-cert
title: "Certification: Databricks Certified Data Engineer Associate"
week: 15
minutes: 900
type: lesson
---
The **Data Engineer Associate** is the most recognized first Databricks credential, and the one most job posts mention. If you're on another track, take the matching associate exam instead (**Data Analyst Associate**, **Machine Learning Associate**, or **Generative AI Engineer Associate**). Many people do the DE Associate as well, since it covers the platform every role uses.

> **Tip:** Start studying in **week 11**, alongside Phase 4: 3–4 hours a week of exam prep, then book the exam for about week 15. Cramming everything at the end is how people fail on details like Auto Loader options and privilege names.

## What to expect

Always confirm on the [official certification page](https://www.databricks.com/learn/certification/data-engineer-associate), because exam guides are updated periodically. Recent versions of the exam:

| | |
|---|---|
| Questions | 45 scored multiple-choice questions (plus possibly unscored ones) |
| Time | 90 minutes |
| Cost | US$200 (plus tax) |
| Delivery | Online proctored, or at a test center |
| Validity | 2 years; then recertify by passing the current exam (or a shorter renewal exam, where offered) |
| Retakes | You can retake after a waiting period (14 days), paying again |
| Prerequisites | None. About 6 months of hands-on experience is recommended; this plan stands in for that |

## The exam sections, mapped to this plan

The current guide is organized in seven sections. The weights tell you where to spend time:

| Section | Weight | Where you covered it |
|---|---|---|
| **Databricks Intelligence Platform** | 6% | The lakehouse; workspace tour; compute types; serverless |
| **Data Ingestion and Loading** | 21% | Auto Loader, `read_files`, `COPY INTO`, files and types, notebooks, Git folders, Databricks Connect |
| **Data Transformation and Modeling** | 22% | PySpark, Spark SQL, semi-structured data, Delta (MERGE, time travel, clustering), medallion, declarative pipelines, SCDs, AUTO CDC |
| **Working with Lakeflow Jobs** | 16% | Jobs, task values, If/else, For each, repair runs, triggers, retries |
| **Implementing CI/CD** | 10% | Asset Bundles, Git workflow, GitHub Actions |
| **Troubleshooting, Monitoring and Optimization** | 10% | Spark internals, query profile, performance tuning, debugging playbook, observability |
| **Governance and Security** | 15% | Unity Catalog privileges, managed vs. external, lineage, masks and filters, Delta Sharing, audit |

Older exam guides had five sections with different weights. If a PDF you find doesn't match this table, check its date and use the newest.

**Ingestion + transformations is 43% of the exam.** Know Auto Loader options, `COPY INTO` behaviour, declarative pipeline syntax and Delta operations cold.

## A study plan that works

```mermaid
flowchart LR
  A["Week 11: read the exam guide, rate each objective green / yellow / red"] --> B["Weeks 11–13: redo the lessons behind red objectives (1–2 per session)"]
  B --> C["Week 14: practice exam #1 → write WHY for every miss"]
  C --> D["Week 15: fix weak areas → practice exam #2 → book the exam"]
  D --> E["Two days before: reread your own notes, not the docs"]
```

1. Download the current **exam guide** and copy every objective into a table in your notes.
2. Rate each objective **green** (could teach it), **yellow** (recognize it) or **red** (no idea).
3. For red and yellow objectives, find the lesson in this app (the table above) and **redo the hands-on part**. Doing beats rereading.
4. Use the official practice material (Databricks Academy's exam prep and practice exam). For **every** wrong answer, write one sentence on **why** the correct answer is right.
5. Take the self-check quiz below. Aim for 80%+ before booking.

## Topics people commonly get wrong

| Topic | The detail that gets tested |
|---|---|
| Auto Loader | `cloudFiles.format`, `cloudFiles.schemaLocation`, schema evolution modes, `_rescued_data`, `availableNow` vs. continuous |
| `COPY INTO` | Idempotent (skips already-loaded files); good for thousands of files, Auto Loader for millions/streaming |
| Pipelines | Streaming table vs. materialized view; `STREAM(...)`; expectations: warn (default), `DROP ROW`, `FAIL UPDATE` |
| AUTO CDC | `KEYS`, `SEQUENCE BY`, `APPLY AS DELETE WHEN`, SCD TYPE 1 vs. 2, `__START_AT`/`__END_AT` |
| Delta | Time travel syntax, `RESTORE`, `VACUUM` retention (7 days default), `OPTIMIZE`, liquid clustering vs. partitioning |
| Unity Catalog | Three-level namespace; `USE CATALOG` + `USE SCHEMA` + `SELECT`; managed vs. external; no DENY; ownership |
| Jobs | Task dependencies, task values, repair runs, retries, conditional tasks, job parameters |
| Compute | Serverless vs. classic; all-purpose vs. job compute; SQL warehouses |
| Bundles | `databricks.yml`, targets, `bundle validate/deploy/run`, development vs. production mode |

## Self-check: exam-style questions

```quiz
Q: A data engineer needs to ingest millions of JSON files arriving continuously in cloud storage, with schema inference and evolution. Which tool fits best?
- [x] Auto Loader (cloudFiles)
- [ ] COPY INTO
- [ ] spark.read.json in a scheduled notebook
- [ ] A CTAS statement
> Auto Loader scales to millions of files, tracks progress in a checkpoint and supports schema evolution.

Q: Which statement about COPY INTO is true?
- [x] Re-running it skips files that were already loaded
- [ ] It reprocesses all files on every run
- [ ] It requires a streaming checkpoint location
- [ ] It can only load Delta files
> COPY INTO is idempotent at the file level.

Q: An expectation is defined as CONSTRAINT valid_qty EXPECT (quantity > 0) with no ON VIOLATION clause. What happens to rows that fail?
- [ ] They are dropped
- [ ] The update fails
- [x] They are written to the target and counted as violations in the metrics
- [ ] They go to a quarantine table automatically
> The default action is warn: keep the row, record the metric.

Q: Which query reads a Delta table as it was 2 versions ago, if the current version is 10?
- [x] SELECT * FROM t VERSION AS OF 8
- [ ] SELECT * FROM t@v-2
- [ ] SELECT * FROM t AS OF 8 DAYS
- [ ] RESTORE t TO VERSION 8 then SELECT
> VERSION AS OF reads an older version without changing the table. RESTORE changes the table.

Q: After running VACUUM with the default retention, which is true?
- [ ] All history is deleted
- [x] Data files no longer referenced by versions within the last 7 days are deleted, so older versions can't be time-traveled
- [ ] The transaction log is deleted
- [ ] Nothing happens until OPTIMIZE runs
> VACUUM removes unreferenced files older than the retention threshold (7 days by default).

Q: A user can see a schema in Catalog Explorer but gets a permission error when querying a table in it. They have SELECT on the table. What's missing most likely?
- [x] USE CATALOG on the catalog or USE SCHEMA on the schema
- [ ] MODIFY on the table
- [ ] CREATE TABLE on the schema
- [ ] Ownership of the table
> Querying requires USE CATALOG and USE SCHEMA on the parents, plus SELECT on the table.

Q: What's the difference between a managed and an external table in Unity Catalog?
- [x] For managed tables UC manages the storage location and lifecycle; dropping deletes the data. For external tables you manage the path; dropping keeps the files
- [ ] External tables can't be queried with SQL
- [ ] Managed tables can't use Delta
- [ ] There is no difference
> Managed tables are the default and recommended for most cases.

Q: In a declarative pipeline, when should a dataset be a streaming table rather than a materialized view?
- [x] When it ingests append-only data incrementally, like files from Auto Loader
- [ ] When it aggregates over the whole history and inputs can change
- [ ] When it joins two small dimension tables
- [ ] Never: materialized views always perform better
> Streaming tables process each input row once. MVs recompute (incrementally when possible) to stay correct when inputs change.

Q: A 6-task job failed at task 4 due to a transient error. What's the most efficient way to complete it?
- [ ] Re-run the whole job
- [x] Repair the run, re-running task 4 and its downstream tasks
- [ ] Clone the job and run the clone
- [ ] Run task 4's notebook manually
> Repair runs re-execute only failed and dependent tasks.

Q: How does one task pass a computed value to a later task's condition?
- [x] dbutils.jobs.taskValues.set in the first task, referenced as {{tasks.<task>.values.<key>}}
- [ ] Writing to a global Python variable
- [ ] Environment variables
- [ ] Widgets in the downstream notebook only
> Task values are the supported way to pass small values between tasks.

Q: Which command deploys a Databricks Asset Bundle to the target named prod?
- [ ] databricks bundle run prod
- [x] databricks bundle deploy -t prod
- [ ] databricks jobs create --target prod
- [ ] databricks workspace import prod
> deploy creates or updates resources; run triggers a job or pipeline.

Q: For a table under 1 TB that's frequently filtered by customer_id and event_date, what does Databricks recommend for data layout?
- [ ] Partition by customer_id
- [ ] Partition by event_date and Z-order by customer_id
- [x] Liquid clustering on the frequently filtered columns (or CLUSTER BY AUTO)
- [ ] No layout optimization is possible
> Partitioning small or medium tables creates small files. Liquid clustering is the recommended default.

Q: Where would you look to find which operator in a slow SQL query spilled to disk?
- [x] The query profile
- [ ] DESCRIBE HISTORY
- [ ] The Unity Catalog lineage graph
- [ ] system.billing.usage
> The query profile shows per-operator time, rows, bytes and spill.

Q: Which feature lets you share live Delta tables with an external organization without copying data?
- [x] Delta Sharing
- [ ] DEEP CLONE
- [ ] External locations
- [ ] Lakehouse Federation
> Delta Sharing is the open protocol for sharing data across organizations and platforms.

Q: A table needs emails visible only to members of the pii_readers group, for everyone else masked. What do you use?
- [ ] A row filter
- [x] A column mask using is_account_group_member('pii_readers')
- [ ] REVOKE SELECT on the column
- [ ] A separate table per group
> Column masks transform values per reader. Row filters remove rows.

Q: In AUTO CDC ... STORED AS SCD TYPE 2, which column tells you when a version stopped being current?
- [ ] _commit_version
- [ ] updated_at
- [x] __END_AT (NULL for the current version)
- [ ] _change_type
> SCD2 targets get __START_AT and __END_AT columns.
```

## Exam day

- Test your camera, microphone and internet the day before (for online proctoring). Clear your desk.
- Flag hard questions and come back: 90 minutes for 45 questions is 2 minutes each.
- Read every option. Many questions have two "correct-sounding" answers, and one fits the **exact** scenario (scale, streaming vs. batch, managed vs. external).
- After passing, add the **badge** to LinkedIn (Credly) and your portfolio README the same day.

> **On the job:** The certification gets your resume past filters. It doesn't replace projects. In interviews, connect them: "I'm certified, and here's the pipeline where I used Auto Loader, AUTO CDC and bundles." That combination is what stands out.

## Checklist
- [ ] Read the current exam guide on the official certification page
- [ ] Rate every objective green, yellow or red in your notes
- [ ] Review the lessons behind every red objective
- [ ] Take a practice exam and review every wrong answer
- [ ] Schedule the exam
- [ ] Pass it and add the badge to LinkedIn and your portfolio README
