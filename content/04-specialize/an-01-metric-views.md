---
id: p4-an-metrics
title: A semantic layer with metric views
week: 11
minutes: 150
type: lesson
track: analyst
workspace: SQL editor=/sql/editor; Catalog=/explore/data
---
Every company has the "why does finance's revenue not match marketing's revenue" meeting. It happens because each dashboard re-implements the metric in its own SQL: one excludes returns, one uses ship date, one averages daily averages. A **semantic layer** defines each metric **once**, and every dashboard, notebook, Genie space and BI tool uses that definition.

On Databricks, that's **metric views**. You declare a source, joins, dimensions and measures in YAML, and Unity Catalog governs them like any other table: permissions, lineage, comments.

## How a metric view works

```mermaid
flowchart LR
  F["gold.fact_orders"] --> MV["metric view: orders_metrics (dimensions + measures, defined once)"]
  DC["gold.dim_customer"] --> MV
  DP["gold.dim_product"] --> MV
  DD["gold.dim_date"] --> MV
  MV --> Q1["SQL: MEASURE(net_revenue) GROUP BY month"]
  MV --> Q2["AI/BI dashboard"]
  MV --> Q3["Genie space"]
  MV --> Q4["BI tools (Power BI, Tableau)"]
```

The key idea: **measures are aggregations that are evaluated at query time, at whatever grain you group by.** A ratio like AOV is stored as `SUM(net_amount) / COUNT(...)`, never as a pre-computed number. That keeps it correct at day, month, tier, or any combination.

## Create one on the flagship star schema

```sql
CREATE OR REPLACE VIEW workspace.gold.orders_metrics
WITH METRICS
LANGUAGE YAML
COMMENT 'Governed order metrics. Use these instead of re-writing revenue SQL.'
AS $$
version: 1.1
source: workspace.gold.fact_orders

joins:
  - name: customer
    source: workspace.gold.dim_customer
    on: source.customer_sk = customer.customer_sk
  - name: product
    source: workspace.gold.dim_product
    on: source.product_sk = product.product_sk
  - name: cal
    source: workspace.gold.dim_date
    on: source.date_key = cal.date_key

dimensions:
  - name: order_date
    expr: cal.date
    comment: "Calendar date the order was placed (UTC)"
  - name: order_week
    expr: DATE_TRUNC('WEEK', cal.date)
    comment: "Week starting Monday"
  - name: order_month
    expr: DATE_TRUNC('MONTH', cal.date)
  - name: day_name
    expr: cal.day_name
  - name: status
    expr: source.status
  - name: customer_tier
    expr: customer.tier
    comment: "Tier at the time of the order (point-in-time SCD2)"
  - name: city
    expr: customer.city
  - name: category
    expr: product.category

measures:
  - name: orders_placed
    expr: COUNT(1)
    comment: "All orders, any status"
  - name: net_orders
    expr: COUNT(1) FILTER (WHERE source.status NOT IN ('cancelled', 'returned'))
  - name: cancelled_orders
    expr: COUNT(1) FILTER (WHERE source.status = 'cancelled')
  - name: gross_revenue
    expr: SUM(source.gross_amount)
    comment: "USD, all statuses"
  - name: net_revenue
    expr: SUM(source.net_amount)
    comment: "USD, excludes cancelled and returned orders"
  - name: avg_order_value
    expr: try_divide(SUM(source.net_amount), COUNT(1) FILTER (WHERE source.status NOT IN ('cancelled', 'returned')))   # NULL, not an error, when a group has no net orders
    comment: "Net revenue / net orders"
  - name: cancellation_rate
    expr: COUNT(1) FILTER (WHERE source.status = 'cancelled') / COUNT(1)
  - name: active_customers
    expr: COUNT(DISTINCT customer.customer_id)
$$;
```

Notes on the YAML:
- **`source`** is the fact table. **`joins`** attach dimensions with an `on` condition (`source.` refers to the fact).
- **Per-measure `FILTER`** clauses let different measures apply different rules in one view. Net and cancelled measures coexist, which a single view-level `filter:` couldn't do.
- **Comments** on dimensions and measures show up in Catalog Explorer and help Genie choose correctly.
- The YAML **version** decides which features are available. If your workspace rejects `1.1`, try `0.1` and remove features it doesn't support.

## Query it

You must wrap measures in `MEASURE()`. Dimensions are used like columns:

```sql
-- monthly KPIs
SELECT order_month,
       MEASURE(net_revenue)       AS net_revenue,
       MEASURE(net_orders)        AS net_orders,
       MEASURE(avg_order_value)   AS aov,
       MEASURE(cancellation_rate) AS cancel_rate
FROM workspace.gold.orders_metrics
GROUP BY order_month
ORDER BY order_month;

-- the same AOV measure, a different grain: still correct
SELECT customer_tier, category, MEASURE(avg_order_value) AS aov
FROM workspace.gold.orders_metrics
GROUP BY ALL
ORDER BY aov DESC;

-- filters work on dimensions
SELECT day_name, MEASURE(net_revenue) AS net_revenue
FROM workspace.gold.orders_metrics
WHERE order_date >= current_date() - INTERVAL 28 DAYS
GROUP BY day_name;
```

**Time intelligence** (week over week, month over month) on top of measures, with a CTE plus a window function:

```sql
WITH m AS (
  SELECT order_week, MEASURE(net_revenue) AS rev
  FROM workspace.gold.orders_metrics
  GROUP BY order_week
)
SELECT order_week, rev,
       LAG(rev) OVER (ORDER BY order_week)                          AS prev_week,
       try_divide(rev - LAG(rev) OVER (ORDER BY order_week),
                  LAG(rev) OVER (ORDER BY order_week))              AS wow_growth
FROM m
ORDER BY order_week;
```

## Prove the definitions: reconcile

Before anyone uses the view, check it against the gold aggregate. These two queries must match:

```sql
SELECT SUM(net_revenue) AS rev, SUM(net_orders) AS n FROM workspace.gold.daily_revenue;
SELECT MEASURE(net_revenue) AS rev, MEASURE(net_orders) AS n FROM workspace.gold.orders_metrics;
```

If they don't, the difference is a definition (status rules, unknown members, date key). Find it before stakeholders do.

## Why averages of averages are wrong

| Day | Net revenue | Net orders | Daily AOV |
|---|---|---|---|
| Mon | 1,000 | 10 | 100 |
| Tue | 100 | 1 | 100 |
| Wed | 3,000 | 10 | 300 |

- Average of daily AOVs: (100 + 100 + 300) / 3 = **166.67**.
- True AOV: 4,100 / 21 = **195.24**.

```viz
avg-of-avg
```

The `avg_order_value` measure always computes the true value, because it re-aggregates the numerator and denominator at the query's grain.

## Govern and document

```sql
GRANT SELECT ON VIEW workspace.gold.orders_metrics TO `account users`;   -- analysts get the view
COMMENT ON TABLE workspace.gold.fact_orders IS 'One row per order, latest status. Grain: order_id. Use orders_metrics for KPIs.';
```

In Catalog Explorer, open the metric view to see its measures, dimensions, comments and lineage back to the fact and dimensions.

> **On the job:** In companies with a semantic layer, an analyst's typical tasks are "add a measure", "add a dimension" or "why does this number differ?". Changes go through a PR on the YAML, because it's code. When a stakeholder asks for "revenue", ask which one (gross or net? order date or ship date? which currency?) and point them to the governed measure.

> **Common mistake:** Pre-computing ratios in a gold table (an `aov` column per day) and letting dashboards average it. Store numerators and denominators; compute ratios at query time.

```quiz
Q: Why does a metric-view ratio measure stay correct at any grain?
- [x] The numerator and denominator are aggregated at query time for the requested grouping
- [ ] Metric views cache every possible grouping
- [ ] Ratios are stored per row
> SUM(x)/COUNT(y) is computed per group, unlike averaging pre-computed ratios.

Q: You need both "net revenue" (excludes cancelled) and "cancelled orders" in one metric view. How?
- [ ] Two separate metric views
- [x] Per-measure FILTER (WHERE …) clauses
- [ ] A view-level filter: status <> 'cancelled'
> A view-level filter would remove cancelled rows from every measure, so cancelled_orders would always be 0.

Q: Daily AOVs are 100, 100 and 300 with 10, 1 and 10 orders. What is the true AOV over the three days?
- [ ] 166.67
- [x] 195.24
- [ ] 200
> Total net revenue 4,100 / 21 orders = 195.24.

Q: How do you query a measure called net_revenue?
- [ ] SELECT net_revenue FROM …
- [ ] SELECT SUM(net_revenue) FROM …
- [x] SELECT MEASURE(net_revenue) FROM … GROUP BY …
> Measures must be wrapped in MEASURE().
```

## Checklist
- [ ] Create `orders_metrics` on the flagship star schema with joins, 8 dimensions and 8 measures
- [ ] Query it at three different grains with `MEASURE()`
- [ ] Write a week-over-week growth query on top of a measure
- [ ] Reconcile the metric view against `gold.daily_revenue` (totals match)
- [ ] Commit the metric view SQL to your repo and explain "averages of averages" in your notes
