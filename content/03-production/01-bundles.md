---
id: p3-bundles
title: Databricks Asset Bundles: your flagship as code
week: 9
minutes: 180
type: lesson
workspace: Jobs & Pipelines=/jobs; Workspace=/browse
---
So far, your pipeline and job exist only because you clicked them into existence. If someone deletes the job, or you need a second copy for testing, you're clicking again, from memory. **Databricks Asset Bundles** describe schemas, volumes, pipelines, jobs and dashboards in YAML next to your code. The CLI then deploys the whole project to any **target** (dev, prod) the same way, every time. That's infrastructure as code, and it's how real teams ship.

## What a bundle does

```mermaid
flowchart LR
  subgraph Repo["Git repo: 02-lakehouse-pipeline/"]
    Y["databricks.yml + resources/*.yml"]
    S["src/: notebooks, pipeline SQL, Python package"]
  end
  Y --> CLI["databricks bundle deploy -t <target>"]
  S --> CLI
  CLI -->|"target: dev"| DEV["[dev you] orders_pipeline, dev_you_orders_* schemas, paused schedule"]
  CLI -->|"target: prod"| PROD["orders_pipeline, orders_* schemas, live schedule"]
```

- **`databricks.yml`**: bundle name, variables and **targets** (environments).
- **`resources/*.yml`**: the resources, in the same shape as the REST API / job YAML.
- **Development mode** (`mode: development`):
  - prefixes resource names with `[dev your_name]` and schema names with `dev_your_name_`
  - pauses schedules
  - lets several developers deploy side by side without collisions
- **Production mode** (`mode: production`): no prefixes, live schedules, and extra validation.

## Step 0: authenticate the CLI

You installed the Databricks CLI in Week 0. Log in with OAuth: it opens a browser and stores a profile, with no token to copy:

```bash
databricks auth login --host https://<your-workspace>.cloud.databricks.com
databricks auth profiles          # shows the profile and whether it's valid
databricks current-user me        # sanity check
```

## Step 1: parameterize the code

Hard-coded names like `workspace.bronze.orders_raw` would make dev and prod write to the **same tables**. Parameterize every catalog, schema and path first.

**Pipeline SQL.** In all three pipeline files, replace the fixed names with configuration parameters:

| Before | After |
|---|---|
| `workspace.bronze.` | `${catalog}.${bronze}.` |
| `workspace.silver.` | `${catalog}.${silver}.` |
| `workspace.gold.` | `${catalog}.${gold}.` |
| `'/Volumes/workspace/bronze/landing/orders'` | `'${landing_root}/orders'` (same for `customers`, `products`) |

The pipeline substitutes `${key}` from its configuration before running the SQL.

**Notebooks.** Replace hard-coded names with widgets. At the top of `generate_orders`:

```python
dbutils.widgets.text("landing_root", "/Volumes/workspace/bronze/landing")
ROOT = dbutils.widgets.get("landing_root")       # replaces the fixed ROOT = "..."
```

In `quality_check` and `status_snapshot`, read schemas from widgets and build table names from them:

```python
for name, default in [("catalog", "workspace"), ("bronze", "bronze"), ("silver", "silver"), ("gold", "gold")]:
    dbutils.widgets.text(name, default)
C, B, S, G = (dbutils.widgets.get(n) for n in ("catalog", "bronze", "silver", "gold"))

fact   = spark.table(f"{C}.{G}.fact_orders")
silver = spark.table(f"{C}.{S}.orders")
# … and so on for every table reference
```

The defaults keep your existing manual setup working. The bundle passes different values per target.

## Step 2: `databricks.yml`

At the root of `02-lakehouse-pipeline/`:

```yaml
bundle:
  name: orders_lakehouse

include:
  - resources/*.yml

variables:
  catalog:
    description: Unity Catalog catalog to deploy into
    default: workspace

targets:
  dev:
    mode: development          # [dev you] prefixes, dev_you_ schema prefixes, paused schedules
    default: true
    workspace:
      host: https://<your-workspace>.cloud.databricks.com

  prod:
    mode: production
    workspace:
      host: https://<your-workspace>.cloud.databricks.com
      root_path: /Workspace/Users/${workspace.current_user.userName}/.bundle/${bundle.name}/${bundle.target}
    # In a company, prod runs as a service principal and the team gets permissions:
    # run_as:
    #   service_principal_name: "<application-id>"
    # permissions:
    #   - group_name: data-engineers
    #     level: CAN_MANAGE
```

> **Free Edition:** You're the only user and prod runs as you, so your "prod" target is a **simulated** production environment: same mechanics, but no service principal. Say this in your README. It shows you know the difference.

## Step 3: resources

**`resources/schemas.yml`**: the bundle owns its own schemas and landing volume, so dev and prod are fully separate:

```yaml
resources:
  schemas:
    bronze:
      catalog_name: ${var.catalog}
      name: orders_bronze
      comment: Raw, append-only
    silver:
      catalog_name: ${var.catalog}
      name: orders_silver
      comment: Cleaned, typed, deduplicated
    gold:
      catalog_name: ${var.catalog}
      name: orders_gold
      comment: Star schema and aggregates

  volumes:
    landing:
      catalog_name: ${var.catalog}
      schema_name: ${resources.schemas.bronze.name}
      name: landing
      comment: Source files land here
```

Always refer to schemas as `${resources.schemas.<key>.name}`, never by literal name. In dev mode the real name becomes `dev_<you>_orders_bronze`, and the reference resolves to it.

**`resources/pipeline.yml`**:

```yaml
resources:
  pipelines:
    orders_pipeline:
      name: orders_pipeline
      catalog: ${var.catalog}
      schema: ${resources.schemas.silver.name}
      serverless: true
      configuration:
        catalog: ${var.catalog}
        bronze: ${resources.schemas.bronze.name}
        silver: ${resources.schemas.silver.name}
        gold: ${resources.schemas.gold.name}
        landing_root: /Volumes/${var.catalog}/${resources.schemas.bronze.name}/landing
      libraries:
        - file:
            path: ../src/pipeline/01_orders.sql
        - file:
            path: ../src/pipeline/02_customers.sql
        - file:
            path: ../src/pipeline/03_gold.sql
```

**`resources/job.yml`**: tip: generate a first draft from your existing job with `databricks bundle generate job --existing-job-id <id>`, then edit it:

```yaml
resources:
  jobs:
    orders_daily:
      name: orders_daily
      max_concurrent_runs: 1
      schedule:
        quartz_cron_expression: "0 0 6 * * ?"
        timezone_id: UTC
      email_notifications:
        on_failure:
          - you@example.com           # replace with your address
      parameters:                     # job parameters are passed to every notebook task as widgets
        - name: catalog
          default: ${var.catalog}
        - name: bronze
          default: ${resources.schemas.bronze.name}
        - name: silver
          default: ${resources.schemas.silver.name}
        - name: gold
          default: ${resources.schemas.gold.name}
        - name: landing_root
          default: /Volumes/${var.catalog}/${resources.schemas.bronze.name}/landing
      tasks:
        - task_key: generate_data
          notebook_task:
            notebook_path: ../src/generate_orders.py
            base_parameters:
              batches: "1"

        - task_key: run_pipeline
          depends_on: [{ task_key: generate_data }]
          max_retries: 2
          timeout_seconds: 1800
          pipeline_task:
            pipeline_id: ${resources.pipelines.orders_pipeline.id}

        - task_key: quality_check
          depends_on: [{ task_key: run_pipeline }]
          notebook_task:
            notebook_path: ../src/quality_check.py

        - task_key: check_quarantine
          depends_on: [{ task_key: quality_check }]
          condition_task:
            op: GREATER_THAN
            left: "{{tasks.quality_check.values.quarantine_pct}}"
            right: "5"

        - task_key: quarantine_alert
          depends_on:
            - task_key: check_quarantine
              outcome: "true"
          notebook_task:
            notebook_path: ../src/quarantine_alert.py
            base_parameters:
              quarantine_pct: "{{tasks.quality_check.values.quarantine_pct}}"

        - task_key: status_snapshot
          depends_on: [{ task_key: quality_check }]
          notebook_task:
            notebook_path: ../src/status_snapshot.py
            base_parameters:
              run_date: "{{job.start_time.iso_date}}"
```

Notebook `.py` files must start with `# Databricks notebook source`. Notebooks committed from a Git folder already do.

## Step 4: validate, deploy, run

```bash
databricks bundle validate             # catches YAML and reference errors
databricks bundle summary              # deployed resources and their workspace URLs
databricks bundle deploy -t dev
databricks bundle run -t dev orders_daily
```

Open [Jobs & Pipelines](ws:/jobs). You'll see `[dev your_name] orders_daily` and `[dev your_name] orders_pipeline`, writing to the `dev_your_name_orders_*` schemas, with a separate landing volume and fresh data. Your manual Phase 2 setup is untouched.

Now deploy **prod once by hand**, to see both environments side by side:

```bash
databricks bundle deploy -t prod
```

From the next lesson on, **only CI deploys prod**. Humans deploy dev; merges to `main` deploy prod. Deploying prod from a laptop is what you do once to learn, never on a team.

> **Free Edition:** Only **one pipeline per type can be active at a time**. Don't run the dev and prod pipelines simultaneously. Wait for one update to finish before starting the other.

## Useful commands

| Command | Does |
|---|---|
| `databricks bundle validate -t prod` | Resolve variables and check config without deploying |
| `databricks bundle deploy -t dev` | Upload files and create/update resources |
| `databricks bundle run -t dev <resource_key>` | Run a job or pipeline update and stream its status |
| `databricks bundle summary` | List deployed resources and their URLs |
| `databricks bundle destroy -t dev` | Delete everything the bundle deployed to that target (careful!) |
| `databricks bundle generate job --existing-job-id <id>` | Turn a UI-built job into YAML |

> **On the job:** Teams usually have a bundle template with `dev`, `staging` and `prod` targets, each pointing to a different workspace or catalog, and prod `run_as` a service principal. Your first "add a new table" task often means: add the SQL file, add it to `resources/pipeline.yml`, deploy to dev, open a PR.

> **Common mistake:** Hard-coding `workspace.silver.orders` in code deployed by a bundle. In dev mode the schema is actually `dev_you_orders_silver`, so the dev job silently reads or writes **prod** tables. Every name must come from a variable or resource reference.

```quiz
Q: What does `mode: development` do to a schema resource named `orders_silver`?
- [x] Deploys it with a user-specific prefix, e.g. dev_yourname_orders_silver
- [ ] Nothing, prefixes only apply to jobs
- [ ] Creates it as a temporary schema
> Dev mode isolates each developer's deployment. That's why code must use resource references, not literal names.

Q: Why must notebook code read table names from parameters in a bundle-deployed project?
- [ ] Widgets are faster than literals
- [x] So the same code reads and writes the right tables in each target (dev vs. prod)
- [ ] Bundles can't deploy notebooks with literals
> Literal names make every target hit the same tables, so dev runs could corrupt prod.

Q: After CI/CD is set up, who should deploy to the prod target?
- [ ] Any engineer, from their laptop
- [x] Only the CI pipeline, after a merge to main
- [ ] Only the team lead, manually
> Deploying from CI makes every prod change reviewed, tested and reproducible.

Q: What does `databricks bundle validate` check? (choose all that apply)
- [x] YAML syntax and schema
- [x] That variables and resource references resolve
- [ ] That your SQL returns correct results
- [ ] That tables exist
> Validation checks configuration, not data or logic. That's what tests and quality gates are for.
```

## Checklist
- [ ] Authenticate with `databricks auth login` and check it with `databricks current-user me`
- [ ] Parameterize the pipeline SQL and notebooks (no hard-coded catalog/schema/path left)
- [ ] Create `databricks.yml` with `dev` and `prod` targets
- [ ] Define schemas, the landing volume, the pipeline and the job in `resources/*.yml`
- [ ] Run `databricks bundle validate` until it's clean
- [ ] Deploy to `dev`, run `orders_daily` from the CLI, and check the `dev_…` schemas fill up
- [ ] Deploy to `prod` once by hand and confirm both copies exist side by side
