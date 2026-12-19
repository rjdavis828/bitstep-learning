---
id: w0-tour
title: Tour the workspace and run your first notebook
week: 0
minutes: 45
type: lesson
workspace: Workspace=/browse; Catalog=/explore/data; SQL editor=/sql/editor
---
## The sidebar, in one minute

Names move around between releases, so your sidebar may differ slightly.

| Section | What's there |
|---|---|
| **Workspace** | Folders, notebooks, files and Git folders. Your home folder is under *Users → you*. |
| **Catalog** | Unity Catalog explorer: catalogs → schemas → tables, volumes, models, functions |
| **Jobs & Pipelines** | Lakeflow Jobs (orchestration) and declarative ETL pipelines |
| **Compute** | SQL warehouses. Notebooks use serverless compute automatically. |
| **SQL Editor / Queries / Dashboards / Genie** | The analyst side: SQL, AI/BI dashboards, natural-language Q&A |
| **Experiments / Models / Serving** | MLflow and model serving |

## Your first notebook

1. Go to [Workspace](ws:/browse). In your home folder, create a folder called `databricks-portfolio`.
2. Inside it, choose **Create → Notebook** and name it `00-hello`.
3. The compute picker (top right) should say **Serverless**. Leave it.
4. Paste this into the first cell and press **Shift+Enter**:

```python
print(spark.version)

trips = spark.table("samples.nyctaxi.trips")
display(trips.limit(10))
```

5. Add a cell below (press **Esc**, then **B**) and run:

```python
trips.printSchema()
print(f"{trips.count():,} rows")
```

6. Now SQL. A cell that starts with `%sql` runs SQL, even inside a Python notebook:

```sql
%sql
SELECT pickup_zip,
       COUNT(*)                  AS trips,
       ROUND(AVG(fare_amount), 2) AS avg_fare
FROM samples.nyctaxi.trips
GROUP BY pickup_zip
ORDER BY trips DESC
LIMIT 10
```

7. Above the result table, click **+ → Visualization** and make a bar chart of `trips` by `pickup_zip`.

## Same query, SQL editor

[Open the SQL editor](ws:/sql/editor), paste the SQL without the `%sql` line, pick the **Serverless Starter Warehouse**, and run it. Notebooks and the SQL editor use different compute but read the same tables. That's the lakehouse idea in practice.

> **Useful shortcuts:** Shift+Enter runs a cell. Esc then A or B inserts a cell above or below. Cmd/Ctrl+/ toggles a comment.

## Checklist
- [ ] Create a `databricks-portfolio` folder in your workspace home
- [ ] Create a notebook and run `spark.version` on serverless compute
- [ ] Query `samples.nyctaxi.trips` with both Python and SQL
- [ ] Turn one result into a bar chart with the visualization editor
- [ ] Run the same query in the SQL editor on the SQL warehouse
