---
id: p2-auto-loader
title: Auto Loader and incremental file ingestion
week: 5
minutes: 150
type: lesson
workspace: Catalog=/explore/data; Workspace=/browse
---
Files are the most common way data reaches a lakehouse: vendor exports, application dumps, event archives. The core problem is the same everywhere: **process each new file exactly once**, even as thousands arrive, schemas drift, and jobs fail and restart. **Auto Loader** (`format("cloudFiles")`) solves it.

## 1. The generator (your flagship's data source)

Create a notebook **`generate_orders`** in your `02-lakehouse-pipeline/src/` Git folder, paste this whole cell, and run it. It's the data source for the entire flagship, so read it through once and understand what mess it creates.

```python
# generate_orders: produces realistic, messy e-commerce data in a UC volume.
# Parameters (widgets) come FIRST so a job can pass them; everything below uses them.
dbutils.widgets.text("batches", "3")
dbutils.widgets.text("orders_per_batch", "500")
BATCHES = int(dbutils.widgets.get("batches"))
N = int(dbutils.widgets.get("orders_per_batch"))

import json, os, random, uuid, datetime as dt

ROOT = "/Volumes/workspace/bronze/landing"
ORDERS, CUSTOMERS, PRODUCTS, STATE_DIR = (f"{ROOT}/{p}" for p in ("orders", "customers", "products", "_state"))
for d in (ORDERS, CUSTOMERS, PRODUCTS, STATE_DIR):
    os.makedirs(d, exist_ok=True)

STATE_FILE = f"{STATE_DIR}/state.json"
state = json.load(open(STATE_FILE)) if os.path.exists(STATE_FILE) else {"next_day": None, "open_orders": [], "customers": {}}

CITIES = ["Austin", "Denver", "Boston", "Seattle", "Chicago", "Miami", "Portland", "Atlanta"]
TIERS = ["bronze", "silver", "gold"]
CATEGORIES = ["books", "electronics", "home", "toys", "sports", "beauty"]

def write_jsonl(folder, prefix, rows):
    path = f"{folder}/{prefix}_{uuid.uuid4().hex[:8]}.json"
    with open(path, "w") as f:
        f.write("\n".join(json.dumps(r) for r in rows))
    return path

def ensure_products():
    path = f"{PRODUCTS}/products.csv"
    if os.path.exists(path):
        return
    rng = random.Random(7)                      # fixed seed: the catalogue is stable
    lines = ["product_id,name,category,list_price"]
    for pid in range(1, 301):
        lines.append(f"{pid},Product {pid},{rng.choice(CATEGORIES)},{rng.uniform(3, 250):.2f}")
    with open(path, "w") as f:
        f.write("\n".join(lines))

def customer_changes(ts):
    """CDC feed: an initial load the first time, then ~20 changes per batch."""
    rows = []
    if not state["customers"]:
        for cid in range(1, 2001):
            c = {"name": f"Customer {cid}", "email": f"c{cid}@example.com",
                 "city": random.choice(CITIES), "tier": random.choice(TIERS)}
            state["customers"][str(cid)] = c
            rows.append({"customer_id": cid, **c, "operation": "INSERT", "updated_at": ts.isoformat()})
        return rows
    for cid in random.sample(sorted(state["customers"]), k=20):
        c = state["customers"][cid]
        if random.random() < 0.05:                                   # account closed
            rows.append({"customer_id": int(cid), **c, "operation": "DELETE", "updated_at": ts.isoformat()})
            del state["customers"][cid]
        else:
            if random.random() < 0.5:
                c["city"] = random.choice([x for x in CITIES if x != c["city"]])
            else:
                c["tier"] = random.choice([x for x in TIERS if x != c["tier"]])
            rows.append({"customer_id": int(cid), **c, "operation": "UPDATE", "updated_at": ts.isoformat()})
    return rows

def orders_batch(day):
    start = dt.datetime.combine(day, dt.time(1, 0))
    new = []
    for _ in range(N):
        ts = (start + dt.timedelta(seconds=random.randint(0, 82_000))).isoformat()
        new.append({"order_id": str(uuid.uuid4()), "customer_id": int(random.choice(sorted(state["customers"]))),
                    "product_id": random.randint(1, 300), "quantity": random.choice([1, 1, 1, 2, 3]),
                    "unit_price": round(random.uniform(3, 250), 2), "status": "placed",
                    "order_ts": ts, "updated_ts": ts})
    # status changes for earlier orders: placed -> shipped/cancelled, shipped -> delivered/returned
    updates = []
    for o in random.sample(state["open_orders"], k=min(len(state["open_orders"]), N // 4)):
        nxt = {"placed": random.choice(["shipped", "shipped", "shipped", "cancelled"]),
               "shipped": random.choice(["delivered", "delivered", "delivered", "returned"])}[o["status"]]
        o = {**o, "status": nxt, "updated_ts": (start + dt.timedelta(seconds=random.randint(0, 82_000))).isoformat()}
        updates.append(o)
    # deliberate mess
    for r in random.sample(new, k=max(1, N // 50)):
        r.pop("customer_id")
    for r in random.sample(new, k=max(1, N // 100)):
        r["quantity"] = -1
    # remember open orders for future status updates (bounded)
    changed = {u["order_id"]: u for u in updates}
    still_open = [changed.get(o["order_id"], o) for o in state["open_orders"]]
    still_open = [o for o in still_open if o["status"] in ("placed", "shipped")]
    still_open += [o for o in new if "customer_id" in o and o["quantity"] > 0]
    state["open_orders"] = still_open[-3000:]
    return new + updates

ensure_products()
day = dt.date.fromisoformat(state["next_day"]) if state["next_day"] else dt.date.today() - dt.timedelta(days=21)
for _ in range(BATCHES):
    if day > dt.date.today():                                         # never generate future-dated orders
        print("caught up to today; nothing more to generate")
        break
    midnight = dt.datetime.combine(day, dt.time(0, 0))
    print("customers:", write_jsonl(CUSTOMERS, f"customers_{day}", customer_changes(midnight)))
    rows = orders_batch(day)
    print("orders:   ", write_jsonl(ORDERS, f"orders_{day}", rows), len(rows), "rows")
    if random.random() < 0.4:                                          # the source re-sends some records
        print("re-sent:  ", write_jsonl(ORDERS, f"orders_{day}_resend", random.sample(rows, k=5)))
    day += dt.timedelta(days=1)

state["next_day"] = day.isoformat()
with open(STATE_FILE, "w") as f:
    json.dump(state, f)
```

Each run simulates `batches` business days, starting three weeks ago and moving forward. Browse the files in [Catalog Explorer](ws:/explore/data) under `workspace → bronze → landing`.

## 2. The problem Auto Loader solves

Naively, you'd `spark.read.json(folder)` every run, which reprocesses **every** file every time, or keep your own list of processed files, which is a bug magnet. Auto Loader:

- **tracks which files it has ingested** in the stream's checkpoint (a scalable key-value store, not a list in memory), so each file is processed once
- **discovers new files** by listing the directory (the default), or in **file notification mode** by subscribing to cloud storage events, which scales to millions of files
- **infers the schema** from a sample, **stores it** in a schema location, and **evolves** it when new columns appear
- **rescues** values that don't match the schema into `_rescued_data` instead of dropping them

Try it here before running it on real data:

```viz
auto-loader
```

## 3. Ingest orders into the lab bronze table

```python
from pyspark.sql import functions as F

LANDING = "/Volumes/workspace/bronze/landing/orders"
BASE = "/Volumes/workspace/stream_lab/checkpoints/orders_bronze"

query = (spark.readStream
    .format("cloudFiles")
    .option("cloudFiles.format", "json")
    .option("cloudFiles.schemaLocation", f"{BASE}/_schema")     # where the inferred schema is tracked
    .option("cloudFiles.inferColumnTypes", "true")              # otherwise every JSON field is a string
    .option("cloudFiles.schemaHints", "unit_price DECIMAL(10,2)")  # pin types you know
    .load(LANDING)
    .withColumn("_ingested_at", F.current_timestamp())
    .withColumn("_source_file", F.col("_metadata.file_path"))
    .writeStream
    .option("checkpointLocation", f"{BASE}/_checkpoint")        # which files/batches are done
    .option("mergeSchema", "true")                              # let the Delta sink accept new columns
    .trigger(availableNow=True)                                 # process everything new, then stop
    .toTable("workspace.stream_lab.orders_bronze"))

query.awaitTermination()
display(spark.sql("""
  SELECT _source_file, COUNT(*) AS n
  FROM workspace.stream_lab.orders_bronze GROUP BY 1 ORDER BY 1
"""))
```

Key options:

| Option | Why |
|---|---|
| `cloudFiles.format` | json, csv, parquet, avro, text, binaryFile, xml |
| `cloudFiles.schemaLocation` | Where the inferred schema and its history are stored. **Required** for inference and evolution |
| `cloudFiles.inferColumnTypes` | Infer numbers and booleans for JSON/CSV instead of all strings |
| `cloudFiles.schemaHints` | Force types for specific columns (decimals, dates, IDs with leading zeros) |
| `cloudFiles.schemaEvolutionMode` | What to do with new columns (see below) |
| `cloudFiles.maxFilesPerTrigger` / `maxBytesPerTrigger` | Rate-limit each micro-batch, e.g. during a big backfill |
| `checkpointLocation` (on the writer) | The stream's memory: which files and batches are done |

`trigger(availableNow=True)` makes a stream behave like an **incremental batch job**: process everything new since last time, in one or more micro-batches, then stop. It's the trigger serverless compute supports, and it's the right choice for scheduled pipelines.

> **Tip:** Keep the **schema location** and the **checkpoint** in separate subfolders, as above. If you ever need to reset a stream's progress, you can then delete just the checkpoint, though see the warning below first.

## 4. Prove it's incremental

Run the generator again with `batches = 2`, then rerun the ingest cell. Only the new files appear in the `_source_file` breakdown. Run the ingest cell a **third** time without generating anything: it finishes immediately with zero new rows. That's **idempotency**: re-running is safe.

> **Warning:** **Deleting the checkpoint is not harmless.** Without it, Auto Loader has no memory of which files it ingested, so the next run **re-ingests every file** in the folder and bronze gets duplicates of everything. Only reset a checkpoint together with a `CREATE OR REPLACE` of the target table, i.e. a deliberate full reload.

## 5. Schema evolution

Land one file with a field the stream has never seen:

```python
import json, uuid
row = {"order_id": str(uuid.uuid4()), "customer_id": 1, "product_id": 1, "quantity": 1,
       "unit_price": 9.99, "status": "placed", "order_ts": "2026-03-01T10:00:00",
       "updated_ts": "2026-03-01T10:00:00", "coupon_code": "SPRING10"}
path = f"/Volumes/workspace/bronze/landing/orders/orders_coupon_{uuid.uuid4().hex[:6]}.json"
with open(path, "w") as f:
    f.write(json.dumps(row))
print(path)   # keep this: you'll delete the file after the lab
```

Rerun the ingest. **The first run fails** with an `UnknownFieldException`. That's by design: in the default mode, Auto Loader records the new column in the schema location and stops, so nothing is silently lost. **Run it again** and `coupon_code` is there, `NULL` for older rows. In a job, you configure a retry on this task so it recovers automatically.

> **Clean up:** this test row (dated 2026-03-01, before any of your customers existed) would otherwise flow into the flagship pipeline as an odd outlier day. After the lab, delete the file with `dbutils.fs.rm(path)` and run `DELETE FROM workspace.stream_lab.orders_bronze WHERE coupon_code IS NOT NULL` on the lab table. The pipeline in later lessons reads `landing/orders`, so the file must be gone before you build it.

| `schemaEvolutionMode` | On a new column |
|---|---|
| `addNewColumns` (default) | Fail once, add the column to the schema, then continue on restart |
| `rescue` | Never change the schema; put unknown fields into `_rescued_data` |
| `failOnNewColumns` | Fail and stay failed until someone updates the schema |
| `none` | Ignore new columns (data is dropped unless `rescuedDataColumn` is set) |

Type mismatches, like `"quantity": "two"` when the schema says `bigint`, go into **`_rescued_data`** as JSON, instead of failing or becoming `NULL`:

```sql
SELECT _rescued_data, _source_file
FROM workspace.stream_lab.orders_bronze
WHERE _rescued_data IS NOT NULL;
```

Monitor that column. A sudden increase means a source changed its format.

## 6. Other ways to load files

| Tool | Style | Tracks processed files? | Best for |
|---|---|---|---|
| **Auto Loader** (`cloudFiles`) | Streaming / incremental | Yes, in the checkpoint; scales to millions | Continuous or scheduled ingestion of many files |
| **`read_files`** in a streaming table | Declarative SQL | Yes (it's Auto Loader underneath) | Pipelines (next lessons) |
| **`COPY INTO`** | SQL batch command | Yes, idempotent: skips files already loaded | Simple scheduled SQL loads of thousands of files |
| **`spark.read` / `read_files` (batch)** | Batch | No | One-off loads, exploration |

```sql
-- COPY INTO: idempotent SQL loading, re-running skips already-loaded files
CREATE TABLE IF NOT EXISTS workspace.stream_lab.products_copy;
COPY INTO workspace.stream_lab.products_copy
FROM '/Volumes/workspace/bronze/landing/products/'
FILEFORMAT = CSV
FORMAT_OPTIONS ('header' = 'true', 'inferSchema' = 'true')
COPY_OPTIONS ('mergeSchema' = 'true');
```

Run the `COPY INTO` twice. The second time it reports 0 rows loaded.

> **Common mistake:** Overwriting a file in place with the same name (e.g. `daily_export.csv` replaced every day). Auto Loader and `COPY INTO` track files by path, so by default the new content is **not** re-ingested. Ask the source to write uniquely named files (with a date or UUID). If they can't, look into `cloudFiles.allowOverwrites`, and understand that it can cause duplicates.

> **On the job:** Your first ingestion ticket will probably be: "vendor X drops files in this bucket, get them into bronze". The checklist:
> - Agree the file naming and format with the source.
> - Pin known types with schema hints.
> - Capture `_metadata` columns.
> - Separate schema location and checkpoint.
> - Choose an evolution mode deliberately.
> - Schedule with `availableNow`.
> - Alert on `_rescued_data` growth.

```quiz
Q: You rerun an Auto Loader stream with availableNow and no new files have arrived. What happens?
- [x] It finishes quickly and writes nothing
- [ ] It re-ingests every file
- [ ] It fails because there is no new data
> The checkpoint records ingested files. Re-runs are idempotent.

Q: Someone deletes the stream's checkpoint folder "to clean up" and reruns it. What happens to bronze?
- [ ] Nothing, the checkpoint only stores logs
- [x] Every file in the landing folder is ingested again, duplicating bronze
- [ ] The stream refuses to start
> The checkpoint is the stream's memory. Reset it only together with a deliberate full reload of the target.

Q: A new field appears in the JSON. With the default schemaEvolutionMode, what does Auto Loader do?
- [ ] Silently drops the field
- [x] Fails the stream once after recording the new column; the restart continues with the new schema
- [ ] Converts the whole record to _rescued_data
> addNewColumns fails on purpose so the change is noticed. A job retry makes it self-healing.

Q: A source writes `export.csv` and overwrites it every day. Why might your Auto Loader stream miss data?
- [x] Files are tracked by path, so a re-used name isn't treated as new by default
- [ ] Auto Loader can't read CSV
- [ ] availableNow only reads files older than a day
> Ask for unique file names, or enable allowOverwrites knowing it can duplicate data.

Q: Where do values that don't fit the schema go, such as "two" in a numeric column?
- [ ] They become NULL with no trace
- [x] Into the _rescued_data column
- [ ] The stream fails
> Rescued data keeps the raw value so nothing is lost. Monitor it.
```

## Checklist
- [ ] Create and run the `generate_orders` notebook (3 batches)
- [ ] Ingest orders into `stream_lab.orders_bronze` with Auto Loader and `availableNow`
- [ ] Generate 2 more batches, rerun, and confirm only new files were ingested
- [ ] Rerun with no new files and confirm nothing is written
- [ ] Land a file with `coupon_code` and watch the fail-then-evolve behaviour
- [ ] Delete the coupon test file afterwards
- [ ] Query `_rescued_data` and the deliberately bad rows (missing customer, negative quantity)
- [ ] Load products with `COPY INTO` twice and confirm the second run loads 0 rows
