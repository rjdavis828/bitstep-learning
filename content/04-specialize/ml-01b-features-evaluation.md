---
id: p4-ml-features
title: "Features and evaluation: point-in-time training sets, leakage, imbalanced metrics and tuning"
week: 11
minutes: 210
type: lesson
track: ml
workspace: Experiments=/ml/experiments; Catalog=/explore/data
---
Most ML failures in industry aren't about algorithms. They're about **data**:
- features computed with information from the future
- labels that weren't settled yet
- metrics that look great on imbalanced data

This lesson builds a **churn model** the way a careful team would, on a dataset where we **planted the signal**, so you can check whether your model finds what's really there.

## The problem

"Every month, list the customers most likely to cancel in the next 30 days, so the retention team can call the top 10%."

```mermaid
flowchart LR
  A["activity events (daily logins, tickets)"] --> PIT["point-in-time features: only data BEFORE each as_of_date"]
  L["labels: churned in (as_of, as_of + 30d]"] --> TS["training set: one row per customer × as_of_date"]
  PIT --> TS
  TS -->|"time-based split"| TR["train (older snapshots)"]
  TS --> VA["validate (next snapshot)"]
  TS --> TE["test (newest snapshot)"]
```

## 1. Generate data with known signal

```python
%pip install -U "mlflow>=3" scikit-learn
dbutils.library.restartPython()
```

```python
import numpy as np, pandas as pd

rng = np.random.default_rng(42)
N, DAYS = 3000, 210
start = pd.Timestamp("2025-06-01")

cust = pd.DataFrame({
    "customer_id": np.arange(1, N + 1),
    "plan": rng.choice(["basic", "plus", "pro"], N, p=[0.5, 0.35, 0.15]),
    "region": rng.choice(["US", "EU", "APAC"], N),
    "signup_day": rng.integers(-300, 60, N),                      # some signed up before the window
})
engagement = rng.beta(2, 2, N)                                    # hidden "true" engagement, 0..1
plan_risk = cust.plan.map({"basic": 1.3, "plus": 1.0, "pro": 0.6}).to_numpy()
daily_hazard = 0.004 * (1.6 - engagement) * plan_risk             # the planted churn mechanism
churn_day = np.where(rng.random(N) < 1 - (1 - daily_hazard) ** DAYS,
                     rng.integers(30, DAYS, N), 10_000)           # 10_000 = never churns in the window

rows = []
for i, c in enumerate(cust.itertuples()):
    for d in range(max(0, c.signup_day), DAYS):
        if d >= churn_day[i]:
            break
        fading = 0.35 if churn_day[i] - d <= 21 else 1.0          # usage drops in the 3 weeks before churn
        rows.append((c.customer_id, start + pd.Timedelta(days=d),
                     rng.poisson(engagement[i] * 3 * fading),
                     rng.poisson(0.03 + (0.25 if churn_day[i] - d <= 21 else 0))))
activity = pd.DataFrame(rows, columns=["customer_id", "event_date", "logins", "tickets"])
cust["churn_date"] = [start + pd.Timedelta(days=int(d)) if d < DAYS else pd.NaT for d in churn_day]
cust["signup_date"] = [start + pd.Timedelta(days=int(d)) for d in cust.signup_day]

spark.sql("CREATE SCHEMA IF NOT EXISTS workspace.ml")
spark.createDataFrame(cust.drop(columns="signup_day")).write.mode("overwrite").saveAsTable("workspace.ml.customers")
spark.createDataFrame(activity).write.mode("overwrite").saveAsTable("workspace.ml.activity")
print(len(cust), "customers,", len(activity), "activity rows,", cust.churn_date.notna().mean().round(3), "churned in window")
```

We know the truth: churners have **low engagement**, are more often on **basic**, and show **falling logins and more tickets** before leaving. A good model should find exactly that.

## 2. Labels: one row per customer per snapshot

```sql
CREATE OR REPLACE TABLE workspace.ml.churn_labels AS
WITH snapshots AS (
  SELECT explode(array(DATE'2025-08-01', DATE'2025-09-01', DATE'2025-10-01', DATE'2025-11-01')) AS as_of_date
)
SELECT c.customer_id, s.as_of_date,
       CASE WHEN c.churn_date > s.as_of_date AND c.churn_date <= s.as_of_date + INTERVAL 30 DAYS
            THEN 1 ELSE 0 END AS churned_30d   -- not CAST(... AS INT): churn_date is NULL for non-churners, and NULL must become 0
FROM workspace.ml.customers c
CROSS JOIN snapshots s
WHERE c.signup_date < s.as_of_date                                  -- existed at the snapshot
  AND (c.churn_date IS NULL OR c.churn_date > s.as_of_date);        -- still active at the snapshot
```

**Label maturity:** the label for `as_of_date` is only known 30 days later. The latest snapshot you can train on is the one at least 30 days old. Training on an immature label is a classic way to teach the model "nobody churns".

## 3. Point-in-time features

Every feature must use **only data before `as_of_date`**. The join condition does the work:

```sql
CREATE OR REPLACE TABLE workspace.ml.churn_training AS
SELECT l.customer_id, l.as_of_date, l.churned_30d,
       c.plan, c.region,
       datediff(l.as_of_date, c.signup_date)                                              AS tenure_days,
       COALESCE(SUM(a.logins)  FILTER (WHERE a.event_date >= l.as_of_date - INTERVAL 7 DAYS), 0)  AS logins_7d,
       COALESCE(SUM(a.logins)  FILTER (WHERE a.event_date >= l.as_of_date - INTERVAL 30 DAYS), 0) AS logins_30d,
       COALESCE(SUM(a.tickets) FILTER (WHERE a.event_date >= l.as_of_date - INTERVAL 30 DAYS), 0) AS tickets_30d,
       COUNT(DISTINCT a.event_date) FILTER (WHERE a.logins > 0
                                            AND a.event_date >= l.as_of_date - INTERVAL 30 DAYS)  AS active_days_30d
FROM workspace.ml.churn_labels l
JOIN workspace.ml.customers c USING (customer_id)
LEFT JOIN workspace.ml.activity a
       ON a.customer_id = l.customer_id
      AND a.event_date <  l.as_of_date                       -- strictly before the snapshot: no future data
      AND a.event_date >= l.as_of_date - INTERVAL 30 DAYS
GROUP BY ALL;

SELECT as_of_date, COUNT(*) AS customers, ROUND(AVG(churned_30d), 3) AS churn_rate
FROM workspace.ml.churn_training GROUP BY as_of_date ORDER BY as_of_date;
```

Expect roughly 10–17% per snapshot, rising over time as engagement drops. Most customers don't churn in any given month, so this is an **imbalanced** problem, which changes how you evaluate. (Real subscription businesses are often more imbalanced still: 1–5% a month.)

> **Common mistake:** writing the label as `CAST(condition AS INT)`. For customers who never churn, `churn_date` is NULL, so the condition is NULL, not false, and the label is NULL. Models then fail on NaN labels, or worse, silently drop those rows and inflate the churn rate. Always check `COUNT_IF(churned_30d IS NULL)` is 0.

> **Tip:** **Feature tables in Unity Catalog.** At scale, teams store features in a UC table with a primary key and a **timestamp key** (`customer_id`, `as_of_date`). The `databricks-feature-engineering` client's `create_training_set(..., feature_lookups=[FeatureLookup(table_name=..., lookup_key="customer_id", timestamp_lookup_key="as_of_date")])` performs exactly this point-in-time join for you, and models trained this way can look up features automatically at serving time. Same idea, managed for you. Learn the SQL version first, so you know what it does.

## 4. Demonstrate leakage (on purpose)

Add a feature computed with the **future**: logins in the 30 days **after** the snapshot. Train on it and watch the metric jump.

```python
from pyspark.sql import functions as F

leaky = spark.sql("""
  SELECT t.*, COALESCE(SUM(a.logins), 0) AS logins_next_30d
  FROM workspace.ml.churn_training t
  LEFT JOIN workspace.ml.activity a
    ON a.customer_id = t.customer_id
   AND a.event_date >= t.as_of_date AND a.event_date < t.as_of_date + INTERVAL 30 DAYS
  GROUP BY ALL""").toPandas()
```

You'll use it in step 6. Keep it far away from anything real.

## 5. Split by time, pick metrics for imbalance

```python
import mlflow
from sklearn.metrics import average_precision_score, roc_auc_score

user = spark.sql("SELECT current_user()").first()[0]
mlflow.set_experiment(f"/Users/{user}/churn_30d")
mlflow.set_registry_uri("databricks-uc")

df = spark.table("workspace.ml.churn_training").toPandas()
df["as_of_date"] = pd.to_datetime(df.as_of_date)
NUM = ["tenure_days", "logins_7d", "logins_30d", "tickets_30d", "active_days_30d"]
CAT = ["plan", "region"]

train = df[df.as_of_date <= "2025-09-01"]
val   = df[df.as_of_date == "2025-10-01"]
test  = df[df.as_of_date == "2025-11-01"]
print({k: (len(v), round(v.churned_30d.mean(), 3)) for k, v in [("train", train), ("val", val), ("test", test)]})

def precision_at_top(y, score, frac=0.10):
    """Of the top 10% highest-risk customers (who'd get a call), what share actually churned?"""
    k = max(1, int(len(score) * frac))
    idx = np.argsort(-np.asarray(score))[:k]
    return float(np.asarray(y)[idx].mean())

def evaluate(y, score):
    return {"pr_auc": average_precision_score(y, score), "roc_auc": roc_auc_score(y, score),
            "precision_top10": precision_at_top(y, score)}
```

| Metric | Answers | Notes |
|---|---|---|
| **Accuracy** | Share of correct predictions | **Misleading here**: predicting "nobody churns" scores ~85% on this data (and ~97% when churn is 3%) |
| **ROC-AUC** | How well scores rank positives above negatives | Can look high on imbalanced data even when the top of the list is mediocre |
| **PR-AUC** (average precision) | Precision/recall trade-off for the rare class | Baseline = churn rate, so compare against that |
| **Precision@top 10%** | Of customers we'd call, how many would churn | **The business metric**: ties directly to the retention team's capacity |
| **Recall** at a threshold | Share of churners we catch | Matters when missing one is expensive (fraud) |

## 6. Baseline, model, and the leakage demo

```python
from sklearn.compose import ColumnTransformer
from sklearn.ensemble import HistGradientBoostingClassifier
from sklearn.linear_model import LogisticRegression
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import OneHotEncoder, StandardScaler

def pipeline(clf, num=NUM):
    pre = ColumnTransformer([("num", StandardScaler(), num),
                             ("cat", OneHotEncoder(handle_unknown="ignore"), CAT)])
    return Pipeline([("pre", pre), ("clf", clf)])

def fit_and_log(name, model, num=NUM, tr=train, va=val, params=None):
    with mlflow.start_run(run_name=name) as run:
        model.fit(tr[num + CAT], tr.churned_30d)
        scores = model.predict_proba(va[num + CAT])[:, 1]
        metrics = evaluate(va.churned_30d, scores)
        mlflow.log_params({"model": name, "features": ",".join(num + CAT), **(params or {})})
        mlflow.log_metrics({f"val_{k}": v for k, v in metrics.items()})
        print(name, {k: round(v, 3) for k, v in metrics.items()})
        return run.info.run_id, metrics

print("base rate (PR-AUC of a random model):", round(val.churned_30d.mean(), 3))
fit_and_log("logreg_baseline", pipeline(LogisticRegression(max_iter=1000, class_weight="balanced")))
fit_and_log("hgb_default", pipeline(HistGradientBoostingClassifier(random_state=0)))

# leakage demo: same model, plus one future feature
lk = leaky.copy(); lk["as_of_date"] = pd.to_datetime(lk.as_of_date)
fit_and_log("LEAKY_do_not_use", pipeline(HistGradientBoostingClassifier(random_state=0), NUM + ["logins_next_30d"]),
            NUM + ["logins_next_30d"], lk[lk.as_of_date <= "2025-09-01"], lk[lk.as_of_date == "2025-10-01"])
```

The leaky model scores near-perfectly, because customers who churn obviously don't log in afterwards. In real projects leakage is subtler: a "last_contact_reason" field filled in **by** the retention call, an aggregate computed over the whole table, or a random split across time. **A suspiciously good metric is a bug until proven otherwise.**

## 7. Tune with nested runs

```python
from itertools import product

best = None
with mlflow.start_run(run_name="hgb_tuning") as parent:
    for lr, leaves, l2 in product([0.03, 0.1], [15, 31], [0.0, 1.0]):
        params = {"learning_rate": lr, "max_leaf_nodes": leaves, "l2_regularization": l2}
        with mlflow.start_run(run_name=f"lr{lr}_leaves{leaves}_l2{l2}", nested=True):
            m = pipeline(HistGradientBoostingClassifier(max_iter=300, random_state=0, **params))
            m.fit(train[NUM + CAT], train.churned_30d)
            s = evaluate(val.churned_30d, m.predict_proba(val[NUM + CAT])[:, 1])
            mlflow.log_params(params)
            mlflow.log_metrics({f"val_{k}": v for k, v in s.items()})
            if best is None or s["pr_auc"] > best[0]:
                best = (s["pr_auc"], params, m)
    mlflow.log_params({f"best_{k}": v for k, v in best[1].items()})
    mlflow.log_metric("best_val_pr_auc", best[0])
print(best[:2])
```

In the Experiments UI, expand `hgb_tuning` to see its child runs, and chart `val_pr_auc` by parameter. For bigger searches, use **Optuna** (`%pip install optuna`), with the same nested-run pattern.

## 8. Final test, error analysis, register

```python
import sklearn
from mlflow.models import infer_signature

class ChurnProbability(mlflow.pyfunc.PythonModel):
    """Wraps the sklearn pipeline so predict() returns P(churn), not a 0/1 label."""
    def __init__(self, pipe):
        self.pipe = pipe
    def predict(self, context, model_input, params=None):
        return self.pipe.predict_proba(model_input[NUM + CAT])[:, 1]

final = best[2]
test_scores = final.predict_proba(test[NUM + CAT])[:, 1]
test_metrics = evaluate(test.churned_30d, test_scores)

with mlflow.start_run(run_name="final_model") as run:
    mlflow.log_params(best[1])
    mlflow.log_metrics({f"test_{k}": v for k, v in test_metrics.items()})
    info = mlflow.pyfunc.log_model(name="model", python_model=ChurnProbability(final),
                                   signature=infer_signature(test[NUM + CAT], test_scores),
                                   input_example=test[NUM + CAT].head(3),
                                   extra_pip_requirements=[f"scikit-learn=={sklearn.__version__}"])
mv = mlflow.register_model(info.model_uri, "workspace.ml.churn_30d")
mlflow.MlflowClient().set_registered_model_alias("workspace.ml.churn_30d", "champion", mv.version)
print(test_metrics)

# slice analysis: does it work equally well per plan?
t = test.assign(score=test_scores)
for plan, g in t.groupby("plan"):
    if g.churned_30d.nunique() == 2:
        print(plan, len(g), round(average_precision_score(g.churned_30d, g.score), 3))
```

Why the wrapper? A raw sklearn classifier logged with `mlflow.sklearn.log_model` returns **class labels** from the generic `predict()` that batch jobs and serving call, but ranking customers needs **probabilities**. Wrapping it makes the deployed model's contract explicit: "input: these 7 columns, output: P(churn)". (Alternatively, pass `pyfunc_predict_fn="predict_proba"`, which returns both class columns.)

Then look at **errors**: the 10 highest-scored customers who **didn't** churn, and the 10 churners with the lowest scores. What do they have in common? Error analysis is where real improvements come from, and interviewers love hearing about it.

Check **feature importance** against the truth you planted. `logins_7d`, `logins_30d`, `tickets_30d` and plan should matter; region shouldn't. Use `sklearn.inspection.permutation_importance` on the validation set.

> **On the job:** A data scientist's first question about any model should be "how was the training set built?". Ask:
> - Is the label mature?
> - Are features point-in-time correct?
> - Is the split by time (or by customer)?
> - Is the metric tied to the business action?
>
> Getting these right matters more than the choice between XGBoost and a random forest.

```quiz
Q: The churn rate is 3%. A model predicts "no churn" for everyone. What's its accuracy?
- [x] About 97%
- [ ] 50%
- [ ] 3%
> Which is why accuracy is useless for imbalanced problems. Use PR-AUC and precision@k.

Q: Which feature is target leakage for "churn in the next 30 days after as_of_date"?
- [ ] Logins in the 7 days before as_of_date
- [x] Number of retention calls made after as_of_date
- [ ] Plan at as_of_date
- [ ] Tenure at as_of_date
> Anything recorded after the prediction moment, especially anything caused by the outcome or the intervention, is leakage.

Q: Why split train/validation/test by snapshot date rather than randomly?
- [x] A random split lets the model learn from the future and overstates performance
- [ ] Random splits are slower
- [ ] Spark can't split randomly
> In production you always predict forward in time. Validation should do the same.

Q: The retention team can call 300 customers a month. Which metric best matches their goal?
- [ ] ROC-AUC
- [x] Precision in the top 300 (precision@k)
- [ ] Accuracy
> Choose the metric that matches the action the predictions drive.
```

## Checklist
- [ ] Generate the churn data and build labels with maturity in mind
- [ ] Build a point-in-time training set with SQL (features strictly before each snapshot)
- [ ] Split by snapshot date and log a logistic-regression baseline
- [ ] Run the leakage demo and explain in your notes why it scores so well
- [ ] Tune with nested runs and compare runs in the Experiments UI
- [ ] Report test metrics once, do a slice and error analysis, and register the model with a `champion` alias
