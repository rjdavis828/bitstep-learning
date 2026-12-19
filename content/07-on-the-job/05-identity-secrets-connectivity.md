---
id: job-identity
title: "Identity, secrets and connecting to real sources"
week: 14
minutes: 120
type: lesson
workspace: Catalog=/explore/data
---
On Free Edition, you are the only user, all data is generated or public, and everything runs as you. At a company you'll deal with:
- **many identities** (people, groups, service principals)
- **secrets** (database passwords, API keys)
- **real sources** (operational databases, SaaS apps, cloud storage, message buses)

This lesson covers what you must understand on day one, even where you can't fully practise it on Free Edition.

## Identities: who is doing this?

```mermaid
flowchart TB
  ACC["Databricks account (one per company): users, groups, service principals, metastores"]
  ACC --> W1["Workspace: prod"]
  ACC --> W2["Workspace: dev"]
  ACC --> UC["Unity Catalog metastore (per region): catalogs prod / dev / sandbox"]
  W1 --> UC
  W2 --> UC
  IDP["Company identity provider (Entra ID, Okta)"] -->|"SCIM sync: users and groups"| ACC
```

| Identity | What it is | Use it for |
|---|---|---|
| **User** | A person, synced from the company IdP | Interactive work, development |
| **Group** | A set of users/SPs (e.g. `data-engineers`, `analysts-eu`) | **All grants.** Never grant to individuals |
| **Service principal (SP)** | A non-human identity with its own credentials (OAuth) | Production jobs, CI/CD, integrations |

Why production runs as a **service principal**:
- It doesn't leave the company or go on vacation (a job owned by a person breaks when they leave).
- Its permissions are exactly what the job needs: least privilege.
- Audit logs clearly show "the pipeline did this", not "Sam did this".

In bundles that's `run_as: { service_principal_name: … }` on the prod target. CI authenticates **as** the SP (ideally via OIDC federation, as in the CI/CD lesson).

## Unity Catalog: the full object model

You've used catalogs, schemas, tables, views, volumes and functions. At a company you'll also meet:

| Object | Purpose |
|---|---|
| **Storage credential** | A cloud IAM role/identity Databricks uses to access cloud storage |
| **External location** | A cloud storage path + credential, governed by UC grants (`READ FILES`, `CREATE EXTERNAL TABLE`) |
| **External table / volume** | Data stored at a path you manage (vs. **managed**, where UC manages storage) |
| **Connection** | Credentials for an external system (database, SaaS), used by Lakehouse Federation and connectors |
| **Foreign catalog** | A catalog that mirrors a database through a connection: query Postgres tables as `pg_prod.public.orders` |
| **Share / recipient** | Delta Sharing objects for sharing data outside the account |

Typical catalog layouts:
- **by environment:** `dev`, `staging`, `prod`, each with `bronze`, `silver`, `gold` schemas
- **by domain:** `sales`, `marketing`, `finance`, each with layer schemas
- often **both**: `prod_sales.gold.orders`

Bundles parameterize the catalog per target (the `catalog` variable you built in Phase 3).

## Secrets: never in code

Passwords and API keys go into **secret scopes**, never into notebooks, repos or job parameters.

```bash
# CLI: create a scope and store a secret (you type the value at the prompt)
databricks secrets create-scope demo
databricks secrets put-secret demo weather_api_key
databricks secrets list-secrets demo
```

```python
api_key = dbutils.secrets.get(scope="demo", key="weather_api_key")
print(api_key)        # prints [REDACTED]: notebooks redact secret values in output
```

- Secret values are **redacted** in notebook output, but code that has the value can still leak it (e.g. by writing it to a table or logging it character by character). Treat any code that handles secrets with care.
- Grant `READ` on a scope only to the groups or SPs that need it.
- Companies often back scopes with a cloud key vault (Azure Key Vault, AWS Secrets Manager) or use UC **connections** to hold database credentials.

> **Free Edition:** Secret scopes are available in most workspaces. Try storing a dummy value (not a real password) to practise. The point is the pattern, not the secret.

## Connecting to sources: choose the right pattern

```mermaid
flowchart LR
  SRC{"Where is the data?"} -->|"Files in cloud storage"| AL["Auto Loader / read_files from an external location or volume"]
  SRC -->|"Operational DB (Postgres, MySQL, SQL Server)"| DB{"Need history/CDC or just a query?"}
  DB -->|"Ad-hoc / small lookups"| FED["Lakehouse Federation: query in place"]
  DB -->|"Ongoing replication with CDC"| LC["Lakeflow Connect managed connector, or Debezium → Kafka"]
  SRC -->|"SaaS (Salesforce, Workday, GA4)"| SAAS["Lakeflow Connect SaaS connector, or a vendor tool (Fivetran)"]
  SRC -->|"Event stream"| K["Kafka / Kinesis / Event Hubs → Structured Streaming"]
  SRC -->|"REST API"| API["Python job: paginate, land raw JSON in a volume, then Auto Loader"]
```

**Lakehouse Federation**: query an external database without copying it:

```sql
-- created by an admin, once
CREATE CONNECTION pg_conn TYPE postgresql
OPTIONS (host 'db.internal.example', port '5432', user secret('db', 'user'), password secret('db', 'password'));
CREATE FOREIGN CATALOG pg_prod USING CONNECTION pg_conn OPTIONS (database 'shop');

-- then, for anyone with grants
SELECT * FROM pg_prod.public.customers LIMIT 10;
```

Good for exploration, small dimension lookups and migrations. For heavy, repeated analytics, **ingest** into Delta instead of hammering the production database.

**JDBC reads**, the classic pattern. You'll see it in existing code:

```python
df = (spark.read.format("jdbc")
      .option("url", "jdbc:postgresql://db.internal.example:5432/shop")
      .option("dbtable", "(SELECT * FROM orders WHERE updated_at >= now() - interval '2 days') src")
      .option("user", dbutils.secrets.get("db", "user"))
      .option("password", dbutils.secrets.get("db", "password"))
      .option("partitionColumn", "order_id").option("lowerBound", 1).option("upperBound", 10_000_000)
      .option("numPartitions", 8)              # parallel reads, but don't overload the source DB
      .load())
```

**REST APIs**: land raw responses first, then process with Auto Loader. That way you can re-process without calling the API again:

```python
import json, requests, datetime as dt

def land_api_page(url: str, params: dict, landing: str):
    resp = requests.get(url, params=params, timeout=30)
    resp.raise_for_status()                                  # fail loudly on HTTP errors
    path = f"{landing}/{dt.datetime.utcnow():%Y/%m/%d/%H%M%S}.json"
    dbutils.fs.put(path, json.dumps(resp.json()), overwrite=False)
    return resp.json().get("next_page")                      # pagination token, API-specific
```

> **Free Edition:** Outbound internet access is limited to trusted domains on Free Edition, so most external APIs and databases aren't reachable. Practise the **landing pattern** with a local generator writing JSON to a volume, which is exactly what your flagship does.

## A permissions model you can explain in an interview

> "Users and groups are synced from our identity provider. Grants go to groups at the schema level in Unity Catalog: analysts get SELECT on gold, engineers read everything and write only in dev. Production jobs run as service principals deployed by CI. Secrets live in scopes or UC connections, never in code. PII columns are tagged and masked; audit logs and lineage are in system tables."

That paragraph, said confidently, answers about five different interview questions.

> **On the job:** The most common access request is "I can't see table X". Check in this order:
> 1. `USE CATALOG`
> 2. `USE SCHEMA`
> 3. `SELECT` on the table, or inherited from the schema
> 4. a row filter hiding the rows
> 5. the wrong workspace (catalogs can be bound to specific workspaces)
>
> Grant to the person's **group**, and record why.

```quiz
Q: Why do production jobs run as a service principal instead of an engineer's user?
- [x] Jobs keep working when people leave, permissions are least-privilege, and audit logs are clear
- [ ] Service principals run faster
- [ ] Users can't run jobs
> Human-owned production jobs are a classic outage cause when someone changes teams or leaves.

Q: Where should a database password used by a job live?
- [ ] In a job parameter
- [ ] In the notebook, in a cell marked "do not share"
- [x] In a secret scope (or a UC connection), read with dbutils.secrets.get
> Never put secrets in code, parameters or Git.

Q: Analysts need occasional queries against a small Postgres reference table. Lightest option?
- [x] Lakehouse Federation via a foreign catalog
- [ ] Build a CDC pipeline with Kafka
- [ ] Export CSVs nightly
> Federation queries in place. Ingest only when volume or frequency justify it.
```

## Checklist
- [ ] Explain user vs. group vs. service principal, and why grants go to groups
- [ ] Create a secret scope, store a dummy secret, and read it in a notebook (see the redaction)
- [ ] Draw the source-connection decision tree for three sources at a company you'd like to join
- [ ] Write the "permissions model" paragraph in your own words and practise saying it
- [ ] Add a `run_as` service principal block (commented, with an explanation) to your flagship bundle's prod target
