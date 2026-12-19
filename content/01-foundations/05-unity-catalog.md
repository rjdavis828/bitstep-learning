---
id: p1-unity-catalog
title: Unity Catalog: catalogs, schemas, volumes and grants
week: 2
minutes: 105
type: lesson
workspace: Catalog=/explore/data; SQL editor=/sql/editor
---
**Unity Catalog (UC)** is the governance layer for everything in Databricks: tables, views, volumes, functions, ML models and dashboards. In a company, UC decides who can see what, records who did what (audit), and tracks where data came from (lineage). Expect to touch it on day one: "request access to the `prod` catalog" is many people's first task.

## The namespace

```text
catalog   .  schema    .  object
workspace .  nyc_taxi  .  trips_raw
```

```mermaid
flowchart TD
  M["Metastore: one per cloud region, shared by workspaces"] --> C1["Catalog: workspace"]
  M --> C2["Catalog: samples (read-only)"]
  M --> C3["Catalog: system (audit, billing, lineage)"]
  C1 --> S1["Schema: nyc_taxi"]
  C1 --> S2["Schema: default"]
  S1 --> T1["Table: trips_raw"]
  S1 --> V1["View: trips_by_zone"]
  S1 --> VOL["Volume: raw (files)"]
  S1 --> F1["Function: fare_bucket"]
  S1 --> MOD["Model: demand_forecast"]
```

| Object | What it is |
|---|---|
| **Metastore** | The top-level container, usually one per region. Workspaces attach to it, so tables can be shared across workspaces |
| **Catalog** | The first level. Companies usually split catalogs by **environment** (`dev`, `staging`, `prod`), by **business unit**, or both |
| **Schema** (database) | Groups related objects, e.g. one per source system or per medallion layer (`bronze`, `silver`, `gold`) |
| **Table** | Managed (UC owns the files and their lifecycle) or external (you own the storage path) |
| **View / materialized view / metric view** | Saved queries; MVs also store results; metric views define business metrics |
| **Volume** | Governed folder for non-tabular files |
| **Function** | SQL or Python UDFs, governed and shareable |
| **Model** | Registered ML models with versions and aliases |

### Managed vs. external tables

| | Managed | External |
|---|---|---|
| Where files live | UC-managed storage location | A path you specify (`LOCATION 's3://…'`) |
| `DROP TABLE` | Files deleted after a retention period; **`UNDROP` works for 7 days** | Only metadata dropped; files stay |
| Optimizations | **Predictive optimization**, automatic liquid clustering, faster metadata | Fewer automatic features |
| Use when | Default for almost everything | Data must stay in a specific location, or other tools write to it |

> **Tip:** Default to **managed** tables. Databricks recommends it, and you get automatic maintenance. External tables are for integration cases.

## Set up your Project 1 schema

```sql
CREATE SCHEMA IF NOT EXISTS workspace.nyc_taxi
  COMMENT 'Project 1: exploratory analysis of NYC taxi trips';

CREATE VOLUME IF NOT EXISTS workspace.nyc_taxi.raw
  COMMENT 'Raw files exactly as downloaded';

USE CATALOG workspace;
USE SCHEMA nyc_taxi;
SELECT current_catalog(), current_schema();
```

## Get real data into a volume

1. Download **three months from the same year** of **Yellow Taxi Trip Records (Parquet)**: `yellow_tripdata_2024-01.parquet`, `2024-02` and `2024-03`. Also download the **Taxi Zone Lookup Table (CSV)**. Both are on the [NYC TLC trip record page](https://www.nyc.gov/site/tlc/about/tlc-trip-record-data.page). Download them in your normal browser: Free Edition limits outbound internet from notebooks.
2. In the [Catalog](ws:/explore/data), open `workspace → nyc_taxi → raw`, then choose **Upload to this volume**.
3. Check that they arrived:

```sql
LIST '/Volumes/workspace/nyc_taxi/raw/';
```

### Real data has schema drift

TLC files from different months and years **don't have identical schemas**. Column types change (`passenger_count` is a long in some files and a double in others), names change case (`Airport_fee` vs `airport_fee`), and 2025 files add `cbd_congestion_fee`. See for yourself:

```python
raw_path = "/Volumes/workspace/nyc_taxi/raw"
files = sorted(f.path for f in dbutils.fs.ls(raw_path) if f.name.startswith("yellow_tripdata_"))
for f in files:
    df = spark.read.parquet(f)
    print(f.split("/")[-1], {c: t for c, t in df.dtypes if c.lower() in ("passenger_count", "airport_fee", "ratecodeid", "pulocationid")})
```

Reading all of them with one glob (`spark.read.parquet(".../*.parquet")`) can fail with a type conflict, or silently take the schema of whichever file it samples. The robust pattern is: **read each file separately, conform it to one explicit target schema, then union**. You'll use this loader in the next lesson:

```python
from functools import reduce
from pyspark.sql import functions as F

TARGET = {
    "VendorID": "INT", "tpep_pickup_datetime": "TIMESTAMP", "tpep_dropoff_datetime": "TIMESTAMP",
    "passenger_count": "INT", "trip_distance": "DOUBLE", "RatecodeID": "INT",
    "store_and_fwd_flag": "STRING", "PULocationID": "INT", "DOLocationID": "INT", "payment_type": "INT",
    "fare_amount": "DECIMAL(10,2)", "extra": "DECIMAL(10,2)", "mta_tax": "DECIMAL(10,2)",
    "tip_amount": "DECIMAL(10,2)", "tolls_amount": "DECIMAL(10,2)", "improvement_surcharge": "DECIMAL(10,2)",
    "total_amount": "DECIMAL(10,2)", "congestion_surcharge": "DECIMAL(10,2)", "airport_fee": "DECIMAL(10,2)",
}

def conform(path):
    df = spark.read.parquet(path)
    by_lower = {c.lower(): c for c in df.columns}          # match names case-insensitively
    cols = []
    for name, typ in TARGET.items():
        src = by_lower.get(name.lower())
        expr = F.expr(f"try_cast(`{src}` AS {typ})") if src else F.lit(None).cast(typ)
        cols.append(expr.alias(name))
    return df.select(*cols, F.lit(path.split("/")[-1]).alias("_source_file"))

trips = reduce(lambda a, b: a.unionByName(b), [conform(f) for f in files])
trips.printSchema()
print(f"{trips.count():,} trips")
```

Then load the zones:

```python
zones = spark.read.option("header", True).csv(f"{raw_path}/taxi_zone_lookup.csv")
display(zones)
```

## Permissions

UC privileges are **additive**: there's no `DENY` in Unity Catalog. A user can do something if they, or a group they belong to, have been granted the privilege on that object or one of its parents. To read a table, a principal needs **all three** of these:

- `USE CATALOG` on the catalog: lets them "enter" it
- `USE SCHEMA` on the schema: lets them "enter" it
- `SELECT` on the table, **or on the schema or catalog**, which is inherited by every table below

Toggle grants and see when the query succeeds:

```viz
uc-permissions
```

Free Edition doesn't have `analysts` or `data_engineers` groups. To run these, replace them with the built-in group `` `account users` ``.

```sql
-- let a group read everything in the schema, current and future tables
GRANT USE CATALOG ON CATALOG workspace TO `analysts`;
GRANT USE SCHEMA, SELECT ON SCHEMA workspace.nyc_taxi TO `analysts`;

-- let engineers build tables in it
GRANT USE SCHEMA, CREATE TABLE, MODIFY, SELECT ON SCHEMA workspace.nyc_taxi TO `data_engineers`;

-- take a privilege away
REVOKE SELECT ON SCHEMA workspace.nyc_taxi FROM `analysts`;

SHOW GRANTS ON SCHEMA workspace.nyc_taxi;
SHOW GRANTS `analysts` ON SCHEMA workspace.nyc_taxi;
```

Common privileges:

| Privilege | On | Allows |
|---|---|---|
| `USE CATALOG` / `USE SCHEMA` | catalog / schema | Traversing into it (required for anything inside) |
| `SELECT` | table, view, or parent | Reading data |
| `MODIFY` | table, or parent | `INSERT`, `UPDATE`, `DELETE`, `MERGE` |
| `CREATE TABLE` / `CREATE VOLUME` / `CREATE FUNCTION` | schema | Creating objects |
| `READ VOLUME` / `WRITE VOLUME` | volume | Reading/writing files |
| `EXECUTE` | function, model | Calling the function or model |
| `ALL PRIVILEGES` | anything | Everything except ownership changes |

**Ownership:**
- The creator of an object owns it. Owners can do anything to it and can grant privileges on it.
- In companies, **transfer ownership to a group** (``ALTER TABLE … OWNER TO `data_engineers` ``). Otherwise, when the person leaves, nobody can manage their tables.
- Always grant to **groups**, never to individual users.

> **Free Edition:** You're the only user in your workspace and you own `workspace`, so you can run every grant statement, but you can't *observe* another user being denied. On the job, test access by asking a teammate, or by using a service principal that has only the grants you intend.

## Discovering metadata with SQL

Every catalog has an `information_schema`, and the `system` catalog has account-wide tables. You'll use these constantly to answer "where is X?" and "who changed Y?":

```sql
-- every table in your catalog, newest first
SELECT table_schema, table_name, table_type, created, last_altered
FROM workspace.information_schema.tables
WHERE table_schema NOT IN ('information_schema')
ORDER BY last_altered DESC;

-- find every column named like "zone" anywhere
SELECT table_schema, table_name, column_name, data_type
FROM workspace.information_schema.columns
WHERE column_name ILIKE '%zone%';

-- who has which privilege on what
SELECT * FROM workspace.information_schema.table_privileges LIMIT 20;
```

## Recovering from mistakes

```sql
DROP TABLE workspace.default.clean_trips;     -- oops
SHOW TABLES DROPPED IN workspace.default;      -- recently dropped managed tables
UNDROP TABLE workspace.default.clean_trips;   -- back, within 7 days
```

(Run this only if you created `clean_trips` in the PySpark lesson.)

## Lineage

Once you create tables from other tables, open a table in [Catalog Explorer](ws:/explore/data) and look at the **Lineage** tab. UC records which tables, columns, notebooks, jobs and dashboards produced or used it, with no setup. On the job you'll use this for impact analysis ("if I change this column, which dashboards break?") and root-cause analysis ("where did this bad value come from?").

> **On the job:** A typical company layout:
> - catalogs `dev`, `staging` and `prod`, each with the same schemas (`bronze`, `silver`, `gold`, or one per domain)
> - engineers can write in `dev`
> - only the CI/CD **service principal** can write in `prod`
> - analysts get `SELECT` on `prod.gold`
>
> Your code takes the catalog name as a parameter, so the same pipeline deploys to every environment (Phase 3).

> **Common mistake:** Granting `SELECT` on a table and wondering why the user still gets `PERMISSION_DENIED`. They also need `USE CATALOG` and `USE SCHEMA` on the parents.

```quiz
Q: An analyst has SELECT on `prod.sales.orders` but gets PERMISSION_DENIED. What's most likely missing?
- [ ] MODIFY on the table
- [x] USE CATALOG on prod and/or USE SCHEMA on prod.sales
- [ ] Ownership of the table
- [ ] A running SQL warehouse
> SELECT isn't enough on its own: you also need USE privileges on every parent.

Q: You grant SELECT on the schema `prod.gold`. A new table is created in that schema next week. Can the grantee read it?
- [x] Yes: privileges on a schema are inherited by current and future objects in it
- [ ] No, grants only apply to tables that existed at grant time
> Inheritance flows down the hierarchy, which is why schema-level grants are convenient.

Q: Someone dropped a managed table by mistake 2 days ago. What do you run?
- [ ] RESTORE TABLE … TO VERSION AS OF 0
- [x] UNDROP TABLE …
- [ ] There's no way back
> Managed tables can be undropped for 7 days. RESTORE is for a table that still exists.

Q: Why should table ownership belong to a group rather than a person?
- [x] So the team can still manage the object when that person leaves or changes role
- [ ] Groups can bypass audit logging
- [ ] Individual users can't own tables in UC
> Ownership by a person is a classic operational risk.

Q: Which statement about UC privileges is true?
- [ ] DENY overrides GRANT
- [x] Privileges are additive; there's no DENY
- [ ] Only metastore admins can grant privileges
> UC has no DENY. Remove access with REVOKE, and design groups carefully.
```

## Checklist
- [ ] Create the `workspace.nyc_taxi` schema and a `raw` volume
- [ ] Download 3 months of 2024 Yellow Taxi Parquet files and the zone lookup CSV
- [ ] Upload them to the volume and list them with `LIST`
- [ ] Print each file's types for the drifting columns and note the differences
- [ ] Load all months with the `conform()` loader and check the row count
- [ ] Run the GRANT/REVOKE examples and `SHOW GRANTS`
- [ ] Query `information_schema` to find every column containing "zone"
- [ ] In your notes, explain which privileges a reader needs and why
