---
id: w0-free-edition
title: Create your Databricks Free Edition workspace
week: 0
minutes: 30
type: setup
workspace: Home=/; Catalog=/explore/data
---
**Databricks Free Edition** is a free, permanent workspace with no credit card required. It runs on **serverless compute**, so there are no clusters to manage. It includes most of what you need for this plan: notebooks, Unity Catalog, a SQL warehouse, Lakeflow pipelines and jobs, AI/BI dashboards, Genie and MLflow.

**Limits to know about** (check the current Free Edition documentation, since limits change):

| Area | Free Edition |
|---|---|
| Compute | **Serverless only**: no custom clusters, no GPUs. Python and SQL only (no R or Scala) |
| SQL warehouses | One warehouse, max size **2X-Small** |
| Jobs | Max **5 concurrent job tasks** per account |
| Pipelines | **1 active pipeline of each type** at a time |
| Model serving / Vector Search | Limited endpoints; **one** Vector Search ("AI Search") endpoint; some models unavailable |
| Apps | Up to 3 Databricks Apps, auto-stopped after 24 hours |
| Not available | Clean rooms, online tables, custom storage locations, SSO and the account console |
| Internet access | Outbound traffic **limited to trusted domains**: most external APIs and databases aren't reachable |
| Connectors | No managed database CDC connectors (Lakeflow Connect) |
| Quotas | Daily compute quotas. Going over **stops compute** until the quota resets |
| Account | For learning and personal, non-commercial projects. Accounts inactive for a long time may be removed, so keep your code in Git |

None of these get in the way of this plan. Lessons call out where Free Edition differs from a company workspace in **Free Edition** callouts, and give a workaround.

## Sign up or sign in (in the right pane)

1. The right pane shows the Databricks sign-in page. If you don't have an account, open the [Free Edition sign-up page](pane:https://www.databricks.com/learn/free-edition) in the pane and choose to sign up.
2. Sign in with **Continue with email**. Databricks sends a one-time code to your inbox. This works even if your account was created with Google. **Google sign-in doesn't work inside this app**, because Google blocks sign-in from embedded browsers.
3. Once you land in your workspace, the app detects its URL (for example `https://dbc-1234abcd-5678.cloud.databricks.com`) and saves it. This checklist's first item ticks itself.

> **"This browser or app may not be secure"?** That's Google refusing embedded sign-in. Go back and use **Continue with email** with the same address. If you'd rather create the account in your normal browser, do that, then sign in here with email.

## Look around

Once you're in, [open the Catalog](ws:/explore/data). You should see:

- **`workspace`**: your catalog. You own it, and everything you build goes here.
- **`samples`**: read-only sample data. You'll use `samples.nyctaxi.trips` and `samples.tpch.*` a lot.
- **`system`** (if shown): system tables for billing, lineage and query history.

## Checklist
- [ ] Sign up for (or sign in to) Databricks Free Edition in the right pane {#signed-in}
- [ ] Confirm the Overview shows your workspace as connected
- [ ] Open Catalog and find the `samples` catalog and the `workspace` catalog
