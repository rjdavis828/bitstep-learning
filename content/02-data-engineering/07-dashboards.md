---
id: p2-dashboards
title: AI/BI dashboards on your gold layer
week: 7
minutes: 105
type: lesson
workspace: SQL editor=/sql/editor
---
Data engineering work is invisible until someone looks at a chart. **AI/BI dashboards** are Databricks' built-in BI layer:
- they're built from **datasets** (SQL queries) and **widgets** on a canvas
- they run on a **SQL warehouse**, with filters and parameters
- they can be published to people who don't have direct access to your tables

Even as a data engineer, you'll build dashboards for pipeline monitoring and to prove your gold layer works.

## Datasets: query the star, compute ratios correctly

In the sidebar, choose **Dashboards → Create dashboard**, then open the **Data** tab and add these datasets.

**1. `daily_kpis`**

```sql
SELECT order_date,
       orders_placed,
       net_orders,
       cancelled_orders,
       net_revenue,
       gross_revenue
FROM workspace.gold.daily_revenue
```

Don't store or average an AOV column. In the counter widget, compute it as a **custom calculation**, `SUM(net_revenue) / SUM(net_orders)`, so it's correct for any date range the filter picks. (The gold lesson showed why averaging daily ratios is wrong.)

**2. `orders_by_segment`**: the star schema in action.

```sql
SELECT d.date        AS order_date,
       c.tier        AS customer_tier_at_order,
       c.city,
       p.category,
       f.status,
       f.net_amount,
       f.gross_amount
FROM workspace.gold.fact_orders f
JOIN workspace.gold.dim_date d     USING (date_key)
JOIN workspace.gold.dim_customer c USING (customer_sk)
JOIN workspace.gold.dim_product p  USING (product_sk)
```

**3. `pipeline_health`**: a monitoring view for you, the engineer.

```sql
SELECT _dq_reason, to_date(_ingested_at) AS ingest_date, COUNT(*) AS rejected
FROM workspace.silver.orders_quarantine
GROUP BY ALL
```

## Canvas: build the page

Lay it out **top to bottom**, from summary to detail:

```mermaid
flowchart TB
  A["Row 1: counters: Net revenue · Net orders · AOV · Cancel rate"] --> B["Row 2: line: net revenue by day · bar: revenue by category"]
  B --> C["Row 3: stacked bar: orders by status by day · table: top cities"]
  C --> D["Row 4 (separate page): pipeline health: quarantine by reason"]
```

1. **Counters** across the top:
   - Net revenue: `SUM(net_revenue)`
   - Net orders
   - AOV: custom calculation
   - Cancel rate: `SUM(cancelled_orders) / SUM(orders_placed)`
2. A **line chart** of net revenue by day, and a **bar chart** of net revenue by category.
3. A **stacked bar** of orders by status, and a **table** of top cities by revenue.
4. A second **page** called "Pipeline health" with quarantined rows by reason over time.
5. Add a **date range filter** and connect it to the date field of **every** dataset. Add a **tier** filter on `orders_by_segment`.
6. Try the built-in **assistant**: describe a chart in plain English ("weekly net revenue by customer tier") and let it draft the widget, then check its query and fix what's wrong.

## Publishing and permissions

When you **Publish**, you choose how viewers' queries run:

| Option | Queries run as | Use when |
|---|---|---|
| **Embed credentials** (shared) | The publisher's identity | Viewers shouldn't need table access. Typical for broad business audiences |
| **Don't embed** (individual) | Each viewer's own identity | Row filters/column masks must apply per viewer, or viewers already have access |

You can also share with users who aren't in the workspace (account-level sharing), and **schedule** a subscription that emails a PDF snapshot. Email delivery depends on your workspace's notification setup, and may be limited on Free Edition.

> **Note:** **Metric views** (Analyst track, Phase 4) let you define measures like "net revenue" and "AOV" **once** in Unity Catalog, so every dashboard and Genie space uses the same definition. In larger teams, dashboards query metric views instead of raw gold tables.

## Dashboard rules that look professional

- **One question per chart, and the title *is* the answer:** "Net revenue up 12% week over week", not "Revenue chart".
- **KPIs at the top, trends in the middle, details at the bottom.**
- **The same filters apply everywhere.** A filter that silently skips one chart destroys trust.
- **Label units and definitions:** "Net revenue (USD, excl. cancelled and returned)". Put definitions in widget descriptions.
- **No pie charts with more than 4 slices**, no 3D, no dual axes unless you must.
- **Show data freshness:** add a dataset `SELECT MAX(_ingested_at) AS data_as_of FROM workspace.bronze.orders_raw` and a small counter "Data as of" on it.

> **On the job:** The fastest way to lose a stakeholder is two dashboards showing two different "revenue" numbers. Before publishing, reconcile your counters against a SQL query on the fact table, and write the definition on the dashboard. When numbers disagree, the cause is almost always a definition difference (gross vs. net, order date vs. ship date, time zone), not a bug.

```quiz
Q: The dashboard shows AOV as AVG(daily_aov) over the selected month. Why is that wrong?
- [x] It weights every day equally regardless of order volume; AOV must be SUM(revenue)/SUM(orders) over the range
- [ ] AVG isn't supported in counters
- [ ] AOV should be a median
> Ratios are non-additive. Compute them from additive components at query time.

Q: Executives without table access must see the dashboard. Which publish option?
- [x] Embed credentials, so queries run with the publisher's permissions
- [ ] Don't embed credentials
- [ ] Grant them ALL PRIVILEGES on gold
> Embedded credentials let viewers see results without direct table grants. Use individual credentials when row-level security must apply per viewer.

Q: Two dashboards show different "revenue" for the same week. What's the most likely cause?
- [ ] A Spark bug
- [x] Different definitions (gross vs. net, date used, filters, time zone)
- [ ] The SQL warehouse is too small
> Definition drift is the classic cause. Metric views and documented definitions prevent it.
```

## Checklist
- [ ] Create a dashboard with the three datasets (KPIs, star-schema segment, pipeline health)
- [ ] Add counters with AOV computed as SUM/SUM, plus a time series and breakdown charts
- [ ] Add a date filter connected to every dataset, and a tier filter
- [ ] Add a "Pipeline health" page with quarantine by reason
- [ ] Reconcile the net revenue counter against a SQL query on `fact_orders`
- [ ] Publish it and take screenshots for your README
