---
id: p1-lakehouse
title: The lakehouse: what Databricks actually is
week: 1
minutes: 75
type: lesson
workspace: SQL editor=/sql/editor; Catalog=/explore/data; Compute=/compute
---
By the end of this lesson you can explain, in plain words and on a whiteboard, what a lakehouse is, which parts make up Databricks, and where your code actually runs. This is the mental model every later lesson builds on, and it's the first thing interviewers probe.

## The problem a lakehouse solves

Most companies used to run **two** data platforms side by side:

1. A **data lake**: cheap object storage (S3, ADLS, GCS) full of CSV, JSON and Parquet files. Data scientists and engineers loved it because it was cheap and held anything. But there were no transactions: a job that died halfway left half-written files, two writers could corrupt a folder, and nobody knew which files were "the table". Lakes tended to rot into **data swamps**.
2. A **data warehouse** (Teradata, Redshift, Snowflake, BigQuery…): fast SQL, ACID transactions and fine-grained permissions. But the data lived in a proprietary format, it cost a lot per TB, and ML teams had to export data out of it to do their work.

So data was copied lake → warehouse with ETL jobs, and the two copies drifted apart. Two systems, two security models, two bills, and constant arguments about which number is right.

| | Data warehouse | Data lake | Lakehouse |
|---|---|---|---|
| Storage | Proprietary, inside the warehouse | Open files in cheap object storage | Open files in object storage **plus a transaction log** |
| Transactions (ACID) | Yes | No | Yes, via the table format |
| Workloads | SQL / BI | ML, data science, raw storage | BI **and** ML **and** streaming on one copy |
| Governance | Strong, table-level | Weak, file-level | Strong, one catalog for everything |
| Weaknesses | Expensive, closed, poor for ML and unstructured data | Swamps, no consistency, slow small files | More concepts to learn |

A **lakehouse** keeps data as open **Parquet** files in your cloud storage and adds an **open table format**, **Delta Lake**, on top. Delta adds a transaction log next to the files. The log gives you warehouse behaviour without copying data into a closed system:

- ACID transactions
- schema enforcement
- `UPDATE`/`DELETE`/`MERGE`
- time travel

> **Note:** Delta Lake isn't the only open table format. **Apache Iceberg** and Apache Hudi solve the same problem. Databricks can expose Delta tables to Iceberg readers (**UniForm**) and manage Iceberg tables in Unity Catalog. In interviews, say "open table format (Delta, Iceberg)" to show you know the landscape.

## The architecture, piece by piece

```mermaid
flowchart LR
  subgraph CP["Control plane (run by Databricks)"]
    UI["Workspace UI, notebooks, jobs scheduler"]
    UC["Unity Catalog: permissions, lineage, audit"]
  end
  subgraph Compute["Compute (serverless or clusters)"]
    D["Spark driver"] --> E1["Executor"]
    D --> E2["Executor"]
    W["SQL warehouse (Photon)"]
  end
  subgraph Storage["Cloud object storage (your data)"]
    T[("Delta tables: Parquet files + _delta_log")]
    V[("Volumes: raw files, CSV, JSON, images")]
  end
  UI --> D
  UI --> W
  UC -. checks every read and write .-> Compute
  E1 --> T
  E2 --> T
  W --> T
  E1 --> V
```

**1. Storage: Delta tables and volumes.**
- Tables are folders of Parquet files plus a `_delta_log/` folder of JSON commits.
- **Volumes** hold non-tabular files: landing CSVs, JSON exports, images, PDFs.
- In Free Edition, Databricks manages this storage for you. In a company, it's the company's own S3 bucket or ADLS container. That's a big selling point: **the data never leaves the customer's account**.

**2. Compute: separate from storage, created on demand.** Because data sits in object storage, you can spin up any amount of compute against it and shut it down when you're done. You pay for compute in **DBUs** (Databricks Units, a normalized unit of processing per hour) plus, on classic compute, the cloud VMs.

| Compute type | What it's for | Who manages it | In Free Edition? |
|---|---|---|---|
| **Serverless notebooks/jobs** | Python/SQL notebooks, jobs | Databricks: starts in seconds, autoscaled | Yes (the default) |
| **Serverless SQL warehouse** | SQL editor, dashboards, BI tools (Power BI, Tableau) | Databricks | Yes (one 2X-Small) |
| **Lakeflow declarative pipelines** | Managed ETL pipelines | Databricks | Yes (limited) |
| **Classic all-purpose clusters** | Interactive work with custom config, libraries, GPUs | You: node types, autoscaling, runtime version | No |
| **Classic job clusters** | A cluster created per job run and terminated after | You | No |

**3. Engine: Apache Spark + Photon.**
- Spark is a distributed engine. A **driver** turns your code into a plan and splits it into **tasks**. **Executors** run those tasks in parallel, each on one **partition** (a chunk) of the data.
- **Photon** is Databricks' vectorized C++ engine. It executes Spark plans faster without any code change, and is always on in SQL warehouses and serverless.

**4. Governance: Unity Catalog (UC).**
- One place for permissions, lineage, auditing and discovery across tables, views, volumes, ML models, functions and dashboards.
- Every name has three levels: `catalog.schema.table` (for example `samples.nyctaxi.trips`).

**5. Control plane vs. data plane.**
- The **control plane** (web UI, job scheduler, notebook storage, UC metadata) runs in Databricks' account.
- The **compute plane** is where data is processed: serverless runs in Databricks' account inside a secured network, classic compute in yours.
- Security-minded interviewers love this distinction.

## How Spark runs a query (preview)

You'll go deep on this in a later lesson. For now, step through what happens when you count trips per zone:

```viz
spark-cluster
```

Three ideas to take away:
- **Work is split into tasks**, one per partition, which run in parallel.
- Operations that need rows with the same key together (`groupBy`, `join`) cause a **shuffle** across the network, and shuffles are the expensive part.
- The **driver** only coordinates. Pulling a huge result back to it (`collect()`) is how notebooks crash.

## Why one copy of the data matters

On the lakehouse, the same `silver.orders` Delta table can serve all of these at once:
- a nightly batch job
- a streaming job appending new orders every minute
- an analyst's dashboard through a SQL warehouse
- a data scientist training a model in a notebook
- an external tool reading it through Delta Sharing

Unity Catalog applies one permission model to all of them. That is the whole pitch.

> **On the job:** In your first weeks you'll mostly hear: "which catalog/schema is prod?", "which compute should this job use?", "who has access to this table?" and "why did this cost so much?". Those are storage, compute, governance and DBUs: the four pieces above. If you can place any question into one of them, you'll get oriented fast.

> **Common mistake:** Calling Databricks "a Spark cluster" or "a data warehouse". It's a platform: open storage + governance + many kinds of compute. Spark is one engine inside it, and SQL warehouses are one kind of compute.

## Try it

Run these in the [SQL editor](ws:/sql/editor) (it uses the SQL warehouse) or in a notebook `%sql` cell (it uses serverless compute):

```sql
SHOW CATALOGS;
SHOW SCHEMAS IN samples;
SHOW TABLES IN samples.nyctaxi;
DESCRIBE EXTENDED samples.nyctaxi.trips;
DESCRIBE DETAIL samples.nyctaxi.trips;     -- format, number of files, size in bytes
```

In the `DESCRIBE EXTENDED` output, find the table's **Type**, **Provider** (format) and **Owner**. In `DESCRIBE DETAIL`, find `numFiles` and `sizeInBytes`. That's the physical side of the table.

Then open [Catalog Explorer](ws:/explore/data), browse to `samples → nyctaxi → trips` and look at the **Lineage** and **Details** tabs. Everything you just queried, UC also shows in the UI.

## Your 60-second interview answer

Practise until you can say this without notes:

> **Interview:** "A lakehouse stores all data once, in open formats like Parquet in cheap cloud storage, and adds a table format like Delta Lake that brings warehouse guarantees (ACID transactions, schema enforcement, time travel) to those files. Storage and compute are separate, so BI, data engineering, streaming and ML all run their own compute against the same governed copy of the data. On Databricks, Unity Catalog governs it all in one place, and Photon and serverless make the SQL side as fast as a warehouse. Result: no copying data between a lake and a warehouse, one security model and one source of truth."

```quiz
Q: What turns a folder of Parquet files into a lakehouse table with ACID transactions?
- [ ] Storing it in a SQL warehouse
- [x] A table format's transaction log, like Delta Lake's `_delta_log`
- [ ] Converting the files to CSV
- [ ] Running it on Photon
> The table format (Delta, Iceberg) adds a log of commits next to the data files. Readers consult the log to know exactly which files make up each version of the table.

Q: In Databricks, which two things are separated so they can scale independently?
- [ ] Unity Catalog and Delta Lake
- [x] Storage and compute
- [ ] The driver and Photon
- [ ] Notebooks and jobs
> Data lives in object storage; compute (serverless, warehouses, clusters) is created on demand against it. You can run many compute engines against one copy of data.

Q: A coworker's notebook crashed with an out-of-memory error on the **driver** after calling `.collect()` on a 200 GB table. Why?
- [ ] Executors can't read 200 GB
- [x] `collect()` pulls every row back to the single driver process
- [ ] Delta tables can't be collected
- [ ] Photon doesn't support Python
> The driver coordinates; executors do the heavy lifting in parallel. Actions like `collect()` and `toPandas()` move the whole result to one machine.

Q: Which statements about Unity Catalog are true? (choose all that apply)
- [x] It uses a three-level namespace: catalog.schema.table
- [x] It governs tables, volumes, models and functions
- [ ] It's a compute engine that runs queries
- [x] It records lineage and audit logs
> UC is governance and metadata, not compute. It checks permissions on every access, regardless of which compute runs the query.
```

## Checklist
- [ ] Run `SHOW CATALOGS` and `SHOW SCHEMAS IN samples`
- [ ] Run `DESCRIBE EXTENDED` on a sample table and find its format and owner
- [ ] Run `DESCRIBE DETAIL` and note the number of files and size
- [ ] Step through the Spark cluster animation and explain a shuffle in your own words
- [ ] Write a 60-second "what is a lakehouse" answer in your notes
