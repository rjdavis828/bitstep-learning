---
id: p4-ml-mlflow
title: "MLflow end to end: experiments, the Unity Catalog registry, batch scoring and serving"
week: 11
minutes: 180
type: lesson
track: ml
workspace: Experiments=/ml/experiments; Catalog=/explore/data; Serving=/ml/endpoints
---
**MLflow** is the backbone of ML on Databricks:
- it **tracks** every training run (parameters, metrics, artifacts, the model)
- it **registers** models in **Unity Catalog**, so they're versioned, permissioned and have lineage like tables
- it packages models so batch jobs and serving endpoints load them the same way

This lesson walks the whole lifecycle once, on a small honest problem. The next lessons go deeper on features, evaluation and MLOps.

## The lifecycle

```mermaid
flowchart LR
  D["Delta table"] --> FE["build_features() shared code"]
  FE --> TR["training runs (tracked in an MLflow experiment)"]
  TR -->|"best on validation"| LM["logged model (artifact + signature)"]
  LM -->|"register"| V["UC model version vN"]
  V -->|"alias @champion"| B["batch scoring job"]
  V -->|"pinned version"| S["serving endpoint"]
  B --> P["predictions table (with model_version)"]
```

## The problem: quote a taxi fare at booking time

Predict `fare_amount` for a trip **when it's booked**. At that moment we know pickup and dropoff zip codes and the time, **not** the trip distance (that's only known at the end).

> **Watch out:** Using `trip_distance` as a feature would score brilliantly and be useless: it's **target leakage**, information you won't have when predicting. Always ask "would I know this value at prediction time?" for every feature.

## Setup

```python
%pip install -U "mlflow>=3" scikit-learn
dbutils.library.restartPython()
```

```python
import mlflow
from mlflow.models import infer_signature
from pyspark.sql import DataFrame, functions as F

mlflow.set_registry_uri("databricks-uc")
user = spark.sql("SELECT current_user()").first()[0]
mlflow.set_experiment(f"/Users/{user}/taxi_fare_quote")      # runs go here, not wherever the notebook happens to be

spark.sql("CREATE SCHEMA IF NOT EXISTS workspace.ml")
MODEL_NAME = "workspace.ml.taxi_fare_quote"
FEATURES = ["pickup_zip", "dropoff_zip", "hour", "dow"]
```

## One feature function for training and scoring

**Train/serve skew** happens when features are computed differently at training and prediction time, and it's the most common silent ML bug. Fix it structurally: **one function**, used by both paths.

```python
def build_features(df: DataFrame) -> DataFrame:
    """Booking-time features. Rows with missing features are dropped (and counted by the caller)."""
    return (df.select(
                F.col("pickup_zip").cast("int"),
                F.col("dropoff_zip").cast("int"),
                F.hour("tpep_pickup_datetime").alias("hour"),
                F.dayofweek("tpep_pickup_datetime").alias("dow"),
                "tpep_pickup_datetime",
                *[c for c in ["fare_amount"] if c in df.columns])
              .dropna(subset=FEATURES))

raw = spark.table("samples.nyctaxi.trips").where("fare_amount > 0 AND fare_amount < 250")
data = build_features(raw)
print(raw.count(), "raw rows →", data.count(), "with complete features")
```

## Split by time, keep a test set untouched

Random splits leak the future into training when data has a time order. Split **by time**: train on the oldest data, **validate** (choose models) on the next slice, and **test** once on the newest.

```python
ts = F.col("tpep_pickup_datetime").cast("long")
q60, q80 = data.select(ts.alias("t")).approxQuantile("t", [0.6, 0.8], 0.001)

pdf = data.withColumn("t", ts).toPandas()          # ~20k rows: fine for pandas. Big data → Spark ML or sampling
train = pdf[pdf.t <  q60]
val   = pdf[(pdf.t >= q60) & (pdf.t < q80)]
test  = pdf[pdf.t >= q80]
X = lambda d: d[FEATURES]
y = lambda d: d["fare_amount"]
print(len(train), len(val), len(test))
```

## Baselines first

A model is only good **relative to something simple**. Log two baselines:

```python
import numpy as np
from sklearn.metrics import mean_absolute_error

with mlflow.start_run(run_name="baseline_global_median"):
    pred = np.full(len(val), y(train).median())
    mlflow.log_metric("val_mae", mean_absolute_error(y(val), pred))

with mlflow.start_run(run_name="baseline_route_median"):
    route = train.groupby(["pickup_zip", "dropoff_zip"]).fare_amount.median()
    pred = val.join(route.rename("r"), on=["pickup_zip", "dropoff_zip"])["r"].fillna(y(train).median())
    mlflow.log_metric("val_mae", mean_absolute_error(y(val), pred))
```

## Train, track, compare

```python
from sklearn.ensemble import RandomForestRegressor

results = {}
for depth in [6, 10, 14]:
    with mlflow.start_run(run_name=f"rf_depth_{depth}") as run:
        model = RandomForestRegressor(n_estimators=200, max_depth=depth, min_samples_leaf=5,
                                      random_state=42, n_jobs=-1)
        model.fit(X(train), y(train))
        val_mae = mean_absolute_error(y(val), model.predict(X(val)))

        mlflow.log_params({"model": "random_forest", "max_depth": depth, "n_estimators": 200, "min_samples_leaf": 5})
        mlflow.log_metric("val_mae", val_mae)
        mlflow.set_tag("features", ",".join(FEATURES))
        info = mlflow.sklearn.log_model(
            model, name="model",                                  # MLflow 3 style; older code uses artifact_path="model"
            signature=infer_signature(X(val), model.predict(X(val))),
            input_example=X(val).head(3))
        results[run.info.run_id] = (val_mae, info.model_uri, model)
        print(depth, round(val_mae, 3))
```

Open [Experiments](ws:/ml/experiments) → `taxi_fare_quote`. Select the runs and use **Compare** to chart `val_mae` against `max_depth`, next to the baselines. Each run stores the parameters, metrics, tags, the model artifact and its **signature** (the input/output schema).

> **Note:** Zip codes are categories, but the tree treats them as numbers (zip 10001 "<" 10002). It works for trees, roughly, and it's fine for this lesson. The next lesson covers proper categorical encoding.

## Pick on validation, report on test (once)

```python
best_run_id, (best_val, best_uri, best_model) = min(results.items(), key=lambda kv: kv[1][0])
test_mae = mean_absolute_error(y(test), best_model.predict(X(test)))
with mlflow.start_run(run_id=best_run_id):
    mlflow.log_metric("test_mae", test_mae)
print(f"best val MAE {best_val:.2f}, test MAE {test_mae:.2f}")
```

You chose among models using validation, so the best validation score is **optimistic**. The test score, measured once, is your honest estimate.

## Register in Unity Catalog and set an alias

```python
from mlflow import MlflowClient

mv = mlflow.register_model(best_uri, MODEL_NAME)
client = MlflowClient()
client.set_registered_model_alias(MODEL_NAME, "champion", mv.version)
client.update_model_version(MODEL_NAME, mv.version, description=f"RF, val MAE {best_val:.2f}, test MAE {test_mae:.2f}")
```

In [Catalog](ws:/explore/data), open `workspace.ml.taxi_fare_quote`: versions, aliases, the source run, and lineage back to the training table.

```viz
model-registry
```

- **Logging ≠ registering.** Logging stores a model inside a run. **Registering** creates an immutable, governed **version** in UC.
- **Aliases** (`champion`, `challenger`) are movable labels. Consumers that load `models:/name@champion` get whichever version the alias points to **at load time**.
- **Serving endpoints are pinned to a version.** Promoting a new champion means updating the endpoint config, usually in an automated deployment job.

## Batch scoring

Batch is the most common deployment pattern: score a table on a schedule.

```python
champion = client.get_model_version_by_alias(MODEL_NAME, "champion")
predict = mlflow.pyfunc.spark_udf(spark, f"models:/{MODEL_NAME}@champion", result_type="double")
# If this errors on serverless while restoring the model environment, add env_manager="local"

to_score = build_features(spark.table("samples.nyctaxi.trips"))        # same feature code as training
scored = (to_score
          .withColumn("predicted_fare", predict(*[F.col(c) for c in FEATURES]))  # order must match the signature
          .withColumn("model_version", F.lit(int(champion.version)))
          .withColumn("scored_at", F.current_timestamp()))
scored.write.mode("overwrite").saveAsTable("workspace.ml.taxi_fare_predictions")
```

This scores the same table we trained on, which **demonstrates the mechanics only**. In production you'd score new bookings. Note the `model_version` column: when someone asks "which model made this prediction?", the table answers.

> **Common mistake:** Building scoring features with different code (or different filters) from training. Nulls that training dropped crash `spark_udf` with a schema error, or silently get odd predictions. Reuse `build_features`, and count how many rows it drops.

## Real-time serving

For low-latency predictions (an app calls an API), create a **model serving endpoint**:

```python
from databricks.sdk import WorkspaceClient
from databricks.sdk.service.serving import EndpointCoreConfigInput, ServedEntityInput

w = WorkspaceClient()
w.serving_endpoints.create_and_wait(
    name="taxi-fare-quote",
    config=EndpointCoreConfigInput(served_entities=[ServedEntityInput(
        entity_name=MODEL_NAME, entity_version=str(champion.version),   # pinned version, not the alias
        workload_size="Small", scale_to_zero_enabled=True)]))

print(w.serving_endpoints.query(name="taxi-fare-quote",
      dataframe_records=[{"pickup_zip": 10001, "dropoff_zip": 10019, "hour": 18, "dow": 6}]).predictions)
```

Clients call `POST /serving-endpoints/taxi-fare-quote/invocations` with JSON in `dataframe_records` or `dataframe_split` format, authenticated with a token or OAuth.

> **Free Edition:** Free Edition limits model serving: active endpoints are limited, there's no GPU, and some features are unavailable. If creating the endpoint fails, test the exact same payload locally:
> ```python
> mlflow.models.predict(f"models:/{MODEL_NAME}@champion",
>                       input_data={"pickup_zip": [10001], "dropoff_zip": [10019], "hour": [18], "dow": [6]},
>                       env_manager="local")
> ```
> Either way, **delete endpoints when you're done**: `w.serving_endpoints.delete("taxi-fare-quote")`.

| Pattern | Latency | Use for |
|---|---|---|
| **Batch** (scheduled job, `spark_udf`) | Minutes to hours | Scores for many rows: churn lists, forecasts, nightly risk scores |
| **Streaming** (Structured Streaming + `spark_udf`) | Seconds | Scoring events as they arrive: fraud flags on transactions |
| **Real-time** (serving endpoint) | Milliseconds | An app or service needs one prediction now: quotes, recommendations |

> **On the job:** Most production ML at companies is **batch**. When asked "how would you deploy this model?", start with "who consumes the predictions, and how fresh do they need to be?". If the answer is "a dashboard tomorrow morning", a serving endpoint is over-engineering.

```quiz
Q: You call mlflow.sklearn.log_model inside a run. What exists afterwards?
- [x] A logged model artifact in the run, but no registered model version yet
- [ ] A new version in Unity Catalog
- [ ] A serving endpoint
> Registering is a separate step that creates an immutable UC model version.

Q: You move the champion alias from v3 to v4. Which consumers use v4 next? (choose all that apply)
- [x] A batch job that loads models:/name@champion on its next run
- [ ] A serving endpoint created with entity_version 3
- [x] A notebook that loads models:/name@champion after the change
> Aliases resolve at load time. Endpoints serve the version in their config until it's updated.

Q: Why is trip_distance a bad feature for a fare quote at booking time?
- [ ] It has nulls
- [x] It's only known after the trip: target leakage
- [ ] Trees can't use continuous features
> Every feature must be available at prediction time.

Q: You picked the best of 3 models by validation MAE. Which number is the honest estimate of production error?
- [ ] The best validation MAE
- [x] The test MAE, measured once on data never used for choosing
- [ ] The training MAE
> Selecting on validation makes the validation score optimistic.
```

## Checklist
- [ ] Set an explicit experiment and write a shared `build_features()` function
- [ ] Split by time into train/validation/test and log two baselines
- [ ] Train at least 3 tracked runs and compare them with the baselines in the Experiments UI
- [ ] Report test MAE once for the best model, register it in UC and set `champion`
- [ ] Batch-score with `spark_udf`, writing `model_version` into the predictions table
- [ ] Create a serving endpoint (or test the payload locally with `mlflow.models.predict`), then delete it
