---
id: p3-testing
title: Testing data code: pytest for PySpark, plus data tests
week: 9
minutes: 150
type: lesson
---
"How do you test your pipelines?" is one of the most common senior-vs-junior filter questions. The strong answer has layers:
- **unit tests** for transformation logic
- **data-quality checks** on real data (expectations, quality gates)
- **integration tests** that run the pipeline end to end in a dev environment

You already have the second. This lesson adds the first and sets up the third.

## The testing pyramid for data

```mermaid
flowchart TB
  U["Unit tests: pytest + local Spark, tiny hand-made DataFrames, seconds, every PR"] --> I["Integration tests: deploy bundle to dev, run the job on generated data, minutes, every PR or merge"]
  I --> D["Data tests in production: expectations, quality gate, reconciliation, every run"]
```

| Layer | Catches | Doesn't catch |
|---|---|---|
| Unit | Logic bugs: wrong filter, NULL handling, dedupe order, edge cases | Config, permissions, real-data surprises |
| Integration | Wiring: wrong table names, schema mismatches, job dependencies | Rare real-world data patterns |
| Data tests | Bad or unexpected **data**: duplicates, freshness, reconciliation | Logic that's consistently wrong |

## 1. Extract logic into a package

Notebooks are hard to unit test. Move the **logic** into plain Python functions in `src/lakehouse/`, and keep notebooks as thin wrappers that read parameters, call functions and write results.

`src/lakehouse/__init__.py` (empty) and `src/lakehouse/transforms.py`:

```python
from pyspark.sql import DataFrame, Window, functions as F

def with_dq_reason(df: DataFrame) -> DataFrame:
    """Add _dq_reason: NULL for valid rows, otherwise the first rule the row breaks.
    Mirrors the quarantine rules in pipeline/01_orders.sql."""
    return df.withColumn(
        "_dq_reason",
        F.when(F.col("order_id").isNull(), "missing order_id")
         .when(F.col("customer_id").isNull(), "missing customer_id")
         .when(F.col("quantity").isNull() | (F.col("quantity") <= 0), "non-positive quantity")
         .when(F.expr("try_cast(order_ts AS TIMESTAMP)").isNull()
               | F.expr("try_cast(updated_ts AS TIMESTAMP)").isNull(), "unparseable timestamp"),
    )

def split_valid_quarantine(df: DataFrame) -> tuple[DataFrame, DataFrame]:
    tagged = with_dq_reason(df)
    valid = tagged.filter(F.col("_dq_reason").isNull()).drop("_dq_reason")
    quarantine = tagged.filter(F.col("_dq_reason").isNotNull())
    return valid, quarantine

def latest_per_key(df: DataFrame, key: str, order_cols: list[str]) -> DataFrame:
    """Keep one row per key: the one with the greatest order_cols (deterministic tie-break)."""
    w = Window.partitionBy(key).orderBy(*[F.col(c).desc() for c in order_cols])
    return df.withColumn("_rn", F.row_number().over(w)).filter("_rn = 1").drop("_rn")
```

`src/lakehouse/quality.py`: the quality gate's checks as functions that **return problems** instead of raising, so they're easy to test:

```python
from pyspark.sql import DataFrame, functions as F

def grain_problems(df: DataFrame, key: str, table: str) -> list[str]:
    dupes = df.groupBy(key).count().filter("count > 1").count()
    nulls = df.filter(F.col(key).isNull()).count()
    out = []
    if dupes:
        out.append(f"{table}: {dupes} duplicate {key} values")
    if nulls:
        out.append(f"{table}: {nulls} NULL {key} values")
    return out

def count_mismatch(a: DataFrame, b: DataFrame, a_name: str, b_name: str) -> list[str]:
    na, nb = a.count(), b.count()
    return [] if na == nb else [f"{a_name} has {na} rows but {b_name} has {nb}"]
```

## 2. Local test setup

PySpark runs on the JVM, so you need Java 17. On a Mac:

```bash
brew install openjdk@17
# openjdk@17 is "keg-only": tell PySpark where it is (add this to ~/.zshrc too)
export JAVA_HOME="$(brew --prefix openjdk@17)/libexec/openjdk.jdk/Contents/Home"

cd 02-lakehouse-pipeline
python3 -m venv .venv && source .venv/bin/activate
printf '.venv/\n__pycache__/\n.pytest_cache/\n.databricks/\n' >> .gitignore   # bundle deploy skips git-ignored files
pip install "pyspark>=3.5,<4.1" pytest
java -version && python -c "import pyspark; print(pyspark.__version__)"
```

Pin versions in a `requirements-dev.txt`, so CI and your laptop use the same ones:

```text
pyspark>=3.5,<4.1
pytest>=8
```

`pyproject.toml`: makes `src/` importable in tests:

```toml
[tool.pytest.ini_options]
pythonpath = ["src"]
testpaths = ["tests"]
```

`tests/conftest.py`: one SparkSession shared by all tests, so they stay fast:

```python
import pytest
from pyspark.sql import SparkSession

@pytest.fixture(scope="session")
def spark():
    spark = (SparkSession.builder
             .master("local[1]")
             .appName("unit-tests")
             .config("spark.sql.shuffle.partitions", "1")    # tiny data: don't create 200 partitions
             .config("spark.sql.ansi.enabled", "true")       # behave like serverless
             .config("spark.sql.session.timeZone", "UTC")
             .getOrCreate())
    yield spark
    spark.stop()
```

## 3. Write tests

`tests/test_transforms.py`:

```python
from decimal import Decimal
from pyspark.testing import assertDataFrameEqual
from lakehouse.transforms import split_valid_quarantine, latest_per_key

SCHEMA = ("order_id string, customer_id bigint, quantity bigint, unit_price decimal(10,2), "
          "status string, order_ts string, updated_ts string")
TS = "2026-03-01T10:00:00"

def test_split_valid_quarantine_assigns_reasons(spark):
    raw = spark.createDataFrame([
        ("a", 1,    2,  Decimal("10.00"), "placed", TS, TS),          # valid
        ("b", None, 1,  Decimal("5.00"),  "placed", TS, TS),          # no customer
        ("c", 2,    -1, Decimal("5.00"),  "placed", TS, TS),          # negative quantity
        ("d", 3,    1,  Decimal("5.00"),  "placed", "not a date", TS),  # bad timestamp
    ], SCHEMA)

    valid, quarantine = split_valid_quarantine(raw)

    assert [r.order_id for r in valid.collect()] == ["a"]
    assertDataFrameEqual(
        quarantine.select("order_id", "_dq_reason"),
        spark.createDataFrame([("b", "missing customer_id"), ("c", "non-positive quantity"),
                               ("d", "unparseable timestamp")], "order_id string, _dq_reason string"),
    )

def test_every_row_is_valid_or_quarantined(spark):
    raw = spark.createDataFrame([("a", None, None, None, None, None, None)], SCHEMA)
    valid, quarantine = split_valid_quarantine(raw)
    assert valid.count() + quarantine.count() == raw.count()

def test_latest_per_key_handles_out_of_order_updates(spark):
    events = spark.createDataFrame([
        ("o1", "delivered", "2026-03-03T09:00:00"),
        ("o1", "placed",    "2026-03-01T09:00:00"),     # older event, arrives later in the list
        ("o1", "shipped",   "2026-03-02T09:00:00"),
        ("o2", "placed",    "2026-03-01T12:00:00"),
    ], "order_id string, status string, updated_ts string")

    result = latest_per_key(events, "order_id", ["updated_ts"])

    assertDataFrameEqual(result.select("order_id", "status"),
                         spark.createDataFrame([("o1", "delivered"), ("o2", "placed")], "order_id string, status string"))

def test_empty_input_gives_empty_output(spark):
    valid, quarantine = split_valid_quarantine(spark.createDataFrame([], SCHEMA))
    assert valid.count() == 0 and quarantine.count() == 0
```

`tests/test_quality.py`:

```python
from lakehouse.quality import grain_problems, count_mismatch

def test_grain_problems_finds_duplicates_and_nulls(spark):
    df = spark.createDataFrame([("a",), ("a",), (None,)], "order_id string")
    problems = grain_problems(df, "order_id", "fact_orders")
    assert any("1 duplicate" in p for p in problems)
    assert any("1 NULL" in p for p in problems)

def test_count_mismatch_is_empty_when_equal(spark):
    df = spark.range(3)
    assert count_mismatch(df, df, "a", "b") == []
```

Run them:

```bash
pytest -q
```

Then **break something on purpose**: change `<= 0` to `< 0` in `with_dq_reason`, run `pytest`, and read the failure diff. A test you've never seen fail isn't proven to work.

What makes a good data unit test:
- **Small, explicit inputs**: 3–6 rows written by hand, each with a comment saying why it's there.
- **One behaviour per test**, named as a sentence: `test_latest_per_key_handles_out_of_order_updates`.
- **Edge cases**: NULLs, empty input, duplicates, ties, out-of-order data, boundary values (0, negative), time zones.
- **Exact types**: `Decimal` for money, so the test fails if someone switches to `double`.
- **`assertDataFrameEqual`** compares schema and rows, ignoring row order by default.

## 4. Use the same code in production

Notebooks in your Git folder's `src/` directory can import the package, because the notebook's folder is on `sys.path`. To be explicit and robust, add this at the top of `quality_check`:

```python
import os, sys
sys.path.append(os.path.abspath("."))        # the notebook's folder: src/
from lakehouse.quality import grain_problems, count_mismatch

failures = []
failures += grain_problems(spark.table(f"{C}.{G}.fact_orders"), "order_id", "fact_orders")
failures += count_mismatch(spark.table(f"{C}.{G}.fact_orders"), spark.table(f"{C}.{S}.orders"),
                           "fact_orders", "silver.orders")
# … the revenue reconciliation and freshness checks as before
if failures:
    raise Exception("Quality gate failed:\n- " + "\n- ".join(failures))
```

Now the production quality gate runs **exactly** the code your tests cover, not a copy of it.

> **Note:** Your pipeline is written in SQL, so `with_dq_reason` mirrors its rules rather than being executed by it. Two ways to close that gap:
> 1. Write the silver step as a **Python pipeline file** that calls `split_valid_quarantine`.
> 2. Keep SQL, and add an **integration test** that runs the dev pipeline on generated data and compares quarantine reasons with the expected counts.
>
> Mention the trade-off in your README.

## 5. Integration tests: run the real thing in dev

The CI lesson will run `databricks bundle deploy -t dev` then `databricks bundle run -t dev orders_daily` on pull requests. The job's quality gate becomes the integration test: if the wiring is wrong (a bad schema reference, a missing parameter), the run fails before the PR merges.

> **Tip:** **Databricks Connect** (`pip install databricks-connect`) lets local pytest run against serverless compute in your workspace instead of local Spark. That's useful when code depends on Databricks-only functions (`read_files`, VARIANT, `ai_query`). Keep pure unit tests on local Spark: they're free, fast and work offline.

> **On the job:** When you fix a data bug, first write a test with the exact rows that broke production, watch it fail, then fix the code. That regression test stops the bug coming back, and "I added a regression test" is a sentence reviewers love.

> **Common mistake:** Testing on a copy of production data with `assert df.count() == 1234567`. It breaks whenever data changes and proves little about the logic. Unit tests use tiny synthetic inputs; checks on real data belong in the quality gate.

```quiz
Q: Which layer catches a wrong schema name in a bundle-deployed job?
- [ ] Unit tests with local Spark
- [x] Integration tests that deploy and run the job in dev
- [ ] Expectations in silver
> Unit tests never touch real configuration. Integration tests exercise the wiring.

Q: Why use `Decimal("10.00")` rather than `10.0` in test data for money columns?
- [x] So the test fails if code switches money to floating point
- [ ] PySpark can't create DOUBLE columns in tests
- [ ] Decimals are faster
> Tests should pin the types you rely on.

Q: Which are good unit-test inputs for a dedupe function? (choose all that apply)
- [x] Two rows with the same key and different timestamps
- [x] Rows arriving out of order
- [x] An empty DataFrame
- [ ] A full copy of last month's production table
> Small, hand-made rows covering edge cases. Production-sized data belongs in data tests.

Q: How should notebooks and tests share transformation logic?
- [ ] Copy the function into the test file
- [x] Put it in a package under src/, imported by both notebooks and tests
- [ ] Use %run on the test notebook
> One implementation, tested once, used in production.
```

## Checklist
- [ ] Create `src/lakehouse/transforms.py` and `quality.py` with the functions above
- [ ] Install Java 17, set `JAVA_HOME`, and pin dev dependencies in `requirements-dev.txt`
- [ ] Set up `pytest` with a session-scoped local SparkSession fixture
- [ ] Write at least 5 tests, including NULL, empty, duplicate and out-of-order cases
- [ ] Break the code on purpose, read the failing diff, then fix it
- [ ] Refactor `quality_check` to call the tested functions and run the job in dev
