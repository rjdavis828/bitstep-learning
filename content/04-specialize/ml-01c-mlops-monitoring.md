---
id: p4-ml-mlops
title: "MLOps: scheduled scoring, champion vs. challenger, monitoring drift and retraining"
week: 11
minutes: 180
type: lesson
track: ml
workspace: Jobs & Pipelines=/jobs; Experiments=/ml/experiments; Catalog=/explore/data
---
A model in a notebook is a prototype. A model in production is a **system**:
- scheduled scoring
- a controlled way to replace the model
- monitoring that tells you when it's going wrong
- a retraining loop

That system is what MLOps means, and what ML engineers are hired to build.

## The production loop

```mermaid
flowchart LR
  NEW["new snapshot of features"] --> SC["score job (@champion)"]
  SC --> PRED["predictions table (+ model_version, scored_at)"]
  PRED --> MON["monitoring: drift, volume, score distribution"]
  LAB["labels arrive 30 days later"] --> PERF["performance on matured labels"]
  PRED --> PERF
  MON -->|"alert"| RT["retrain job"]
  PERF -->|"degraded"| RT
  RT --> CH["new version → @challenger"]
  CH -->|"beats champion on recent data"| PROMO["promote: move @champion"]
  PROMO --> SC
```

## 1. Package the scoring as code

Put the feature logic in your repo (as in Phase 3) so training, scoring and tests share it. `src/churn/features.py`:

```python
FEATURE_SQL = """
SELECT c.customer_id, DATE'{as_of}' AS as_of_date, c.plan, c.region,
       datediff(DATE'{as_of}', c.signup_date) AS tenure_days,
       COALESCE(SUM(a.logins)  FILTER (WHERE a.event_date >= DATE'{as_of}' - INTERVAL 7 DAYS), 0)  AS logins_7d,
       COALESCE(SUM(a.logins), 0)                                                                 AS logins_30d,
       COALESCE(SUM(a.tickets), 0)                                                                AS tickets_30d,
       COUNT(DISTINCT a.event_date) FILTER (WHERE a.logins > 0)                                   AS active_days_30d
FROM {catalog}.ml.customers c
LEFT JOIN {catalog}.ml.activity a
       ON a.customer_id = c.customer_id
      AND a.event_date <  DATE'{as_of}'
      AND a.event_date >= DATE'{as_of}' - INTERVAL 30 DAYS
WHERE c.signup_date < DATE'{as_of}' AND (c.churn_date IS NULL OR c.churn_date > DATE'{as_of}')
GROUP BY ALL
"""

FEATURES = ["tenure_days", "logins_7d", "logins_30d", "tickets_30d", "active_days_30d", "plan", "region"]

def features_as_of(spark, as_of: str, catalog: str = "workspace"):
    return spark.sql(FEATURE_SQL.format(as_of=as_of, catalog=catalog))
```

Notice: these are the **same definitions** as the training set. A unit test can assert that `features_as_of` for a training snapshot equals the training table's rows for that snapshot. That's how teams catch train/serve skew in CI.

## 2. The scoring job

Notebook `src/score_churn.py`, scheduled monthly (or daily, with a rolling `as_of`):

```python
import mlflow
from mlflow import MlflowClient
from pyspark.sql import Window, functions as F
from churn.features import features_as_of, FEATURES

dbutils.widgets.text("as_of", "2025-12-01")
dbutils.widgets.text("model", "workspace.ml.churn_30d")
as_of, model_name = dbutils.widgets.get("as_of"), dbutils.widgets.get("model")

mlflow.set_registry_uri("databricks-uc")
champ = MlflowClient().get_model_version_by_alias(model_name, "champion")
predict = mlflow.pyfunc.spark_udf(spark, f"models:/{model_name}/{champ.version}", result_type="double")

feats = features_as_of(spark, as_of)
assert feats.count() > 0, f"No customers to score for {as_of}"

scored = (feats.withColumn("churn_score", predict(*[F.col(c) for c in FEATURES]))
               .withColumn("risk_rank", F.percent_rank().over(Window.orderBy(F.desc("churn_score"))))
               .withColumn("model_version", F.lit(int(champ.version)))
               .withColumn("scored_at", F.current_timestamp()))

(scored.write.mode("overwrite")
       .option("replaceWhere", f"as_of_date = DATE'{as_of}'")     # idempotent per snapshot
       .saveAsTable("workspace.ml.churn_predictions"))
```

Design choices to point out in interviews:
- It loads the champion **by version number** after resolving the alias once, so every row in a run uses the same model even if someone moves the alias mid-run.
- It writes **`model_version` and `scored_at`** for lineage and audit.
- **`replaceWhere`** on the snapshot makes re-runs idempotent.
- It **asserts** on empty input, failing loudly instead of writing an empty table.

> **Note:** The first run creates the table, but `replaceWhere` needs the table to exist. Either create it first with `CREATE TABLE IF NOT EXISTS ... (schema)`, or run the first write without the option.

## 3. Champion vs. challenger

When a new model version is trained, register it as `@challenger` and compare both on the **most recent matured snapshot that neither model trained or was tested on**. In this course the 2025-11-01 snapshot was already the champion's test set, so for a fair comparison either train the challenger on Aug–Oct only, or extend `snapshots` in the previous lesson with a later matured date and compare on that. In production, this is simply "last month's snapshot, now that its labels have matured":

```python
from sklearn.metrics import average_precision_score

def score_version(version, pdf):
    m = mlflow.pyfunc.load_model(f"models:/workspace.ml.churn_30d/{version}")
    return average_precision_score(pdf.churned_30d, m.predict(pdf[FEATURES]))

client = MlflowClient()
champ = client.get_model_version_by_alias("workspace.ml.churn_30d", "champion").version
chall = client.get_model_version_by_alias("workspace.ml.churn_30d", "challenger").version
recent = spark.table("workspace.ml.churn_training").where("as_of_date = '2025-11-01'").toPandas()

c1, c2 = score_version(champ, recent), score_version(chall, recent)
print(f"champion v{champ}: {c1:.3f}   challenger v{chall}: {c2:.3f}")
if c2 > c1 * 1.02:                       # require a meaningful improvement, not noise
    client.set_registered_model_alias("workspace.ml.churn_30d", "champion", chall)
    print("promoted")
```

> **Watch out:** This works because the previous lesson logged a wrapper whose `predict()` returns **probabilities**. A raw sklearn classifier logged with `mlflow.sklearn.log_model` returns **class labels (0/1)** from `predict()`, so PR-AUC would be terrible and every customer would get a 0 or 1 "score". Check what your scoring job actually receives: this bug ships to production more often than you'd think.

In companies this comparison runs as a **deployment job**: a Lakeflow job triggered when a new version is registered. It runs evaluation, optionally waits for a human **approval** task, then promotes. With separate catalogs per environment, promotion copies the version: `client.copy_model_version(src_model_uri="models:/dev.ml.churn_30d/7", dst_name="prod.ml.churn_30d")`.

## 4. Monitoring: what can go wrong after deployment

| Failure | Symptom | How you detect it |
|---|---|---|
| **Upstream data bug** | A feature is suddenly all zeros or nulls | Feature null rate and mean per run; volume checks |
| **Data drift** | Feature distributions shift (new market, product change) | PSI / KS per feature vs. the training baseline |
| **Prediction drift** | Score distribution shifts | Mean score, share above threshold, over time |
| **Concept drift** | Same features, different outcome relationship | Performance on matured labels drops |
| **Silent failure** | Job "succeeds" but scores nobody | Row counts per run, freshness |

```viz
drift-psi
```

**PSI in SQL** for one feature, comparing the latest scoring snapshot with the training data:

```sql
WITH base AS (
  SELECT width_bucket(logins_30d, 0, 150, 10) AS bin, COUNT(*) / SUM(COUNT(*)) OVER () AS p
  FROM workspace.ml.churn_training WHERE as_of_date <= '2025-09-01' GROUP BY 1
),
cur AS (
  SELECT width_bucket(logins_30d, 0, 150, 10) AS bin, COUNT(*) / SUM(COUNT(*)) OVER () AS p
  FROM workspace.ml.churn_predictions WHERE as_of_date = (SELECT MAX(as_of_date) FROM workspace.ml.churn_predictions) GROUP BY 1
)
SELECT ROUND(SUM((COALESCE(c.p, 1e-4) - COALESCE(b.p, 1e-4)) * LN(COALESCE(c.p, 1e-4) / COALESCE(b.p, 1e-4))), 4) AS psi_logins_30d
FROM base b FULL OUTER JOIN cur c USING (bin);
```

Rules of thumb: **< 0.1** stable, **0.1–0.25** investigate, **> 0.25** significant drift. Pick bins from the training data. The small constant avoids `ln(0)` for empty bins.

**Performance once labels mature:** 30 days after each snapshot, join predictions to the outcome and track precision@top-10% over time. That's the metric the business cares about.

```sql
SELECT p.as_of_date, p.model_version,
       AVG(l.churned_30d) FILTER (WHERE p.risk_rank <= 0.10) AS precision_top10,
       AVG(l.churned_30d)                                    AS base_rate
FROM workspace.ml.churn_predictions p
JOIN workspace.ml.churn_labels l USING (customer_id, as_of_date)
GROUP BY ALL
ORDER BY p.as_of_date;
```

**Lakehouse Monitoring** can compute profile metrics and drift for a table automatically, including an **inference profile** for prediction tables, with a generated dashboard. Point it at `churn_predictions` with `model_version` as the model ID column. Free Edition may not support every monitoring feature; the SQL above works everywhere.

## 5. Retraining triggers

| Trigger | Pros | Cons |
|---|---|---|
| **Schedule** (e.g. monthly) | Simple, predictable | Retrains even when unnecessary; reacts slowly |
| **Drift alert** | Reacts to change | Drift doesn't always hurt performance |
| **Performance drop** | Retrains when it matters | Labels arrive late (here, 30 days) |

Common practice: **scheduled retraining + champion/challenger gate + drift alerts that page a human**. Never auto-promote without an evaluation gate.

## 6. Ship it like the flagship

Add the ML jobs to a bundle (`resources/ml_jobs.yml`):

```yaml
resources:
  jobs:
    churn_monthly:
      name: churn_monthly
      schedule:
        quartz_cron_expression: "0 0 7 1 * ?"     # 07:00 UTC on the 1st of each month
        timezone_id: UTC
      tasks:
        - task_key: score
          notebook_task:
            notebook_path: ../src/score_churn.py
            base_parameters: { as_of: "{{job.start_time.iso_date}}" }
        - task_key: drift_check
          depends_on: [{ task_key: score }]
          notebook_task: { notebook_path: ../src/drift_check.py }
```

CI tests for ML code:
- `features_as_of` matches the training definitions
- the model signature accepts a sample row
- the loaded model returns probabilities in [0, 1]
- the scoring notebook fails on empty input

> **On the job:** In an ML engineering interview, "how do you know your model still works?" is guaranteed. Answer with layers:
> 1. Data checks (volume, nulls, freshness)
> 2. Drift metrics (PSI) with alert thresholds
> 3. Performance on matured labels, tracked per model version
> 4. A retraining schedule with a champion/challenger gate
>
> Mention that labels are delayed, and how that shapes monitoring.

```quiz
Q: Why does the scoring job resolve @champion to a version number once, then load that version?
- [x] So all rows in one run use the same model, even if the alias moves during the run
- [ ] Aliases can't be loaded by spark_udf
- [ ] Version numbers load faster
> Pinning per run gives consistent, auditable output.

Q: PSI for logins_30d jumps from 0.03 to 0.6 overnight. What do you check first?
- [x] Upstream data: did the source or feature pipeline change (nulls, units, a broken join)?
- [ ] Retrain immediately
- [ ] Raise the alert threshold
> Sudden huge drift is usually a data bug, not a changing world.

Q: A raw sklearn classifier, loaded as pyfunc, feeds your PR-AUC calculation via predict(), and the score is terrible. Likely cause?
- [x] predict() returns class labels, not probabilities
- [ ] PR-AUC doesn't work for classifiers
- [ ] The model wasn't registered
> Log a wrapper that returns P(class), or use predict_proba explicitly.

Q: Your churn labels mature 30 days after scoring. What does that mean for monitoring?
- [x] Performance can only be measured with a 30-day delay, so you also need faster signals like drift and volume
- [ ] You can't monitor the model
- [ ] Use training accuracy instead
> Delayed labels are why drift and data checks exist.
```

## Checklist
- [ ] Put the feature SQL in a shared module and use it in the scoring notebook
- [ ] Build `score_churn` with alias → version pinning, `model_version`, `replaceWhere` and an empty-input assert
- [ ] Register a second model version as `@challenger` and run the champion/challenger comparison
- [ ] Compute PSI for at least two features with SQL
- [ ] Write the matured-label performance query per model version
- [ ] Define the scoring job in a bundle and list the CI tests you'd add
