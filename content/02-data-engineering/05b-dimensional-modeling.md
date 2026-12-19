---
id: p2-modeling
title: Dimensional modeling: building the gold star schema
week: 6
minutes: 150
type: lesson
workspace: Jobs & Pipelines=/jobs; SQL editor=/sql/editor
---
Gold tables are what the business actually uses: dashboards, metric definitions, ML features, finance reports. **Dimensional modeling** (Ralph Kimball's star schema) is still the most common way to design them, and "design a star schema for X" is a staple interview question. This lesson teaches the concepts, then you build the flagship's gold layer.

## Facts and dimensions

- A **fact table** records **business events or measurements**: orders, payments, page views, shipments. It's mostly **foreign keys** plus **numeric measures** (amount, quantity, duration). It's long: millions to billions of rows.
- A **dimension table** describes the **who, what, where, when** of those events: customer, product, store, date. It's mostly **descriptive attributes** used to filter and group. It's wide but relatively short.

```mermaid
erDiagram
  FACT_ORDERS }o--|| DIM_CUSTOMER : customer_sk
  FACT_ORDERS }o--|| DIM_PRODUCT : product_sk
  FACT_ORDERS }o--|| DIM_DATE : date_key
  FACT_ORDERS {
    string order_id "degenerate dimension"
    int date_key FK
    bigint customer_sk FK
    bigint product_sk FK
    string status
    bigint quantity "additive"
    decimal gross_amount "additive"
    decimal net_amount "additive"
  }
  DIM_CUSTOMER {
    bigint customer_sk PK
    bigint customer_id "business key"
    string city "SCD2"
    string tier "SCD2"
    timestamp valid_from
    timestamp valid_to
    boolean is_current
  }
  DIM_PRODUCT {
    bigint product_sk PK
    bigint product_id
    string category
    decimal list_price
  }
  DIM_DATE {
    int date_key PK
    date date
    int year
    int month
    string day_name
    boolean is_weekend
  }
```

A star schema is easy for BI tools and humans to query: one hop from the fact to any dimension. A **snowflake** normalizes dimensions further (product → category → department tables). That saves a little space, costs extra joins and confuses analysts, so on a lakehouse, prefer stars.

## The four-step design process

Kimball's method, which also works as an interview answer template:

1. **Choose the business process.** Orders? Shipments? Payments? One fact table per process.
2. **Declare the grain.** Exactly what does one row represent? "One row per order" or "one row per order line" or "one row per order per day". **This is the most important decision.** Mixing grains in one table causes double counting.
3. **Identify the dimensions.** Everything true at the moment of the event that you'd filter or group by: date, customer, product, channel.
4. **Identify the facts (measures).** Numbers at that grain: quantity, amount, discount.

## Types of fact tables

| Type | One row per | Example | Updated? |
|---|---|---|---|
| **Transaction** | Event | An order, a payment | Inserted (sometimes corrected) |
| **Periodic snapshot** | Entity per period | Account balance per day, inventory per week | New rows each period |
| **Accumulating snapshot** | Process instance, with milestone dates | An order with placed/shipped/delivered timestamps | Updated as milestones happen |
| **Factless** | Event with no measure | Student attended class, promo was shown | Inserted |

Your `fact_orders` is a transaction fact with the latest status: a light accumulating snapshot.

## Measures: additive or not?

| Kind | Can you SUM across all dimensions? | Examples |
|---|---|---|
| **Additive** | Yes | Revenue, quantity, cost |
| **Semi-additive** | Not across time | Account balance, inventory level (average or take the last value over time) |
| **Non-additive** | Never | Ratios and averages: AOV, conversion rate, margin % |

Store the **additive components** (revenue and order count) and compute ratios at query time: `SUM(revenue) / SUM(orders)`. **Never average a pre-computed average.** Averaging daily AOVs gives a quiet day the same weight as Black Friday.

## More dimension concepts

- **Surrogate keys:** facts join to dimensions on warehouse-generated keys, not source IDs. They let you keep SCD2 versions, survive source key changes, and combine sources.
- **Unknown member:** a dimension row with key `-1` ("Unknown") so facts with a missing or late-arriving dimension still join, and get counted instead of vanishing.
- **Degenerate dimension:** an identifier with no attributes of its own (`order_id`, invoice number) kept on the fact.
- **Conformed dimensions:** the same `dim_customer` and `dim_date` shared by every fact table (orders, returns, support tickets), so metrics line up across processes.
- **Role-playing dimensions:** one `dim_date` used as order date, ship date and delivery date.
- **Junk dimension:** a small table combining low-cardinality flags (is_gift, channel, payment_type) to keep the fact narrow.

> **Note:** **One Big Table (OBT)**, a fully denormalized wide table, is also common on lakehouses for specific dashboards or ML features. It's fast to query but duplicates attributes and is hard to keep consistent. A good pattern is a star schema in gold, plus OBT-style views or materialized views on top for specific consumers.

## Build the flagship gold layer

Add **`03_gold.sql`** to your pipeline's source folder:

```sql
-- ---------- dim_date: one row per calendar day ----------
CREATE OR REFRESH MATERIALIZED VIEW workspace.gold.dim_date
COMMENT 'Calendar dimension. Grain: one row per day, 2025-01-01..2027-12-31.'
AS SELECT CAST(date_format(d, 'yyyyMMdd') AS INT) AS date_key,
          d                          AS date,
          year(d)                    AS year,
          quarter(d)                 AS quarter,
          month(d)                   AS month,
          date_format(d, 'MMMM')     AS month_name,
          weekofyear(d)              AS iso_week,
          dayofweek(d)               AS day_of_week,      -- 1 = Sunday
          date_format(d, 'EEEE')     AS day_name,
          dayofweek(d) IN (1, 7)     AS is_weekend
FROM (SELECT explode(sequence(DATE'2025-01-01', DATE'2027-12-31', INTERVAL 1 DAY)) AS d);

-- ---------- dim_product: Type 1 ----------
CREATE OR REFRESH MATERIALIZED VIEW workspace.gold.dim_product
COMMENT 'Product dimension (SCD1). Grain: product. product_sk = -1 is the unknown member.'
AS SELECT xxhash64(product_id) AS product_sk, product_id, name, category, list_price
   FROM workspace.silver.products
   UNION ALL
   SELECT -1, NULL, 'Unknown product', 'Unknown', NULL;

-- ---------- dim_customer: Type 2, from the AUTO CDC history ----------
CREATE OR REFRESH MATERIALIZED VIEW workspace.gold.dim_customer
COMMENT 'Customer dimension (SCD2 on city, tier). Grain: customer version. customer_sk = -1 is the unknown member.'
AS SELECT xxhash64(customer_id, __START_AT) AS customer_sk,
          customer_id, name, email, city, tier,
          __START_AT          AS valid_from,
          __END_AT            AS valid_to,
          __END_AT IS NULL    AS is_current
   FROM workspace.silver.customers_history
   UNION ALL
   SELECT -1, NULL, 'Unknown customer', NULL, 'Unknown', 'Unknown', TIMESTAMP'1900-01-01', NULL, true;

-- ---------- fact_orders: transaction fact, latest status ----------
CREATE OR REFRESH MATERIALIZED VIEW workspace.gold.fact_orders (
  CONSTRAINT known_customer EXPECT (customer_sk <> -1),
  CONSTRAINT known_product  EXPECT (product_sk <> -1)
)
COMMENT 'One row per order with its latest status. Point-in-time customer version. Amounts in USD. Grain: order_id.'
AS SELECT o.order_id,                                                 -- degenerate dimension
          CAST(date_format(o.order_ts, 'yyyyMMdd') AS INT) AS date_key,
          COALESCE(c.customer_sk, -1) AS customer_sk,
          COALESCE(p.product_sk, -1)  AS product_sk,
          o.status,
          o.quantity,
          o.unit_price,
          o.amount AS gross_amount,
          CASE WHEN o.status IN ('cancelled', 'returned') THEN 0 ELSE o.amount END AS net_amount,
          o.order_ts,
          o.updated_ts
FROM workspace.silver.orders o
LEFT JOIN workspace.gold.dim_customer c
       ON c.customer_id = o.customer_id
      AND o.order_ts >= c.valid_from
      AND (c.valid_to IS NULL OR o.order_ts < c.valid_to)
LEFT JOIN workspace.gold.dim_product p
       ON p.product_id = o.product_id;

-- ---------- daily_revenue: aggregate for the dashboard ----------
CREATE OR REFRESH MATERIALIZED VIEW workspace.gold.daily_revenue
COMMENT 'Daily order KPIs. Grain: day. AOV is NOT stored: compute SUM(net_revenue) / SUM(net_orders).'
AS SELECT d.date                                                       AS order_date,
          COUNT(*)                                                     AS orders_placed,
          COUNT_IF(f.status NOT IN ('cancelled', 'returned'))          AS net_orders,
          COUNT_IF(f.status = 'cancelled')                             AS cancelled_orders,
          SUM(f.gross_amount)                                          AS gross_revenue,
          SUM(f.net_amount)                                            AS net_revenue
FROM workspace.gold.fact_orders f
JOIN workspace.gold.dim_date d USING (date_key)
GROUP BY d.date;
```

Design decisions worth explaining in your README:
- **Materialized views, not streaming tables**, because orders change status after they land. When an order is cancelled, `fact_orders` and `daily_revenue` must change too.
- **Hash surrogate keys** (`xxhash64`) are deterministic, so rebuilding gives the same keys. The unknown member (`-1`) keeps facts with missing dimensions in the totals.
- **Point-in-time join** to the customer version valid at order time, with a **LEFT** join.
- **Warn-only expectations** on the fact: unknown members are counted, not dropped.
- **Gross vs. net** revenue are explicit columns, so "revenue" never means two different things.

Run the pipeline. The graph now spans bronze → silver → gold.

## Test the model

These checks belong in your quality-check notebook (built in the Jobs lesson):

```sql
-- 1) grain: exactly one row per order
SELECT COUNT(*) AS rows, COUNT(DISTINCT order_id) AS orders FROM workspace.gold.fact_orders;

-- 2) reconciliation: no fan-out, no loss, versus silver
SELECT (SELECT COUNT(*) FROM workspace.silver.orders) AS silver_orders,
       (SELECT COUNT(*) FROM workspace.gold.fact_orders) AS fact_orders;

-- 3) referential integrity: how many facts hit the unknown member?
SELECT COUNT_IF(customer_sk = -1) AS unknown_customer, COUNT_IF(product_sk = -1) AS unknown_product
FROM workspace.gold.fact_orders;

-- 4) the aggregate adds up to the fact
SELECT (SELECT SUM(net_revenue) FROM workspace.gold.daily_revenue) AS agg,
       (SELECT SUM(net_amount)  FROM workspace.gold.fact_orders)  AS fact;

-- 5) the right way to compute AOV over a period
SELECT ROUND(SUM(net_revenue) / NULLIF(SUM(net_orders), 0), 2) AS aov_correct,
       ROUND(AVG(net_revenue / NULLIF(net_orders, 0)), 2)      AS aov_wrong_avg_of_avgs
FROM workspace.gold.daily_revenue;
```

Query 5 shows the two AOV numbers differ. The first is correct.

Then answer a business question across the star:

```sql
-- revenue by customer tier AT THE TIME OF ORDER, by product category, last 14 days
SELECT c.tier, p.category, ROUND(SUM(f.net_amount), 2) AS net_revenue, COUNT(*) AS orders
FROM workspace.gold.fact_orders f
JOIN workspace.gold.dim_customer c USING (customer_sk)
JOIN workspace.gold.dim_product  p USING (product_sk)
JOIN workspace.gold.dim_date     d USING (date_key)
WHERE d.date >= (SELECT MAX(order_date) - INTERVAL 14 DAYS FROM workspace.gold.daily_revenue)   -- last 14 days of data, whenever you run it
GROUP BY ALL
ORDER BY net_revenue DESC;
```

> **On the job:** Before building any gold table, write a one-paragraph **spec**: business question, grain, keys, measures (additive?), dimensions, refresh cadence, consumers. Get the stakeholder to agree to it. Half of all "the numbers are wrong" escalations are really "we never agreed what the number means".

> **Common mistake:** Building gold tables shaped around one dashboard ("sales_dashboard_table_v3"). When the next dashboard comes, you build another, and the two disagree. Model **business processes** (facts) and **entities** (dimensions) once, then build thin views for each consumer.

```quiz
Q: What's the first decision when designing a fact table?
- [ ] The clustering keys
- [x] The grain: what one row represents
- [ ] Which BI tool will read it
- [ ] The surrogate key algorithm
> The grain determines everything else, and mixing grains causes double counting.

Q: Your daily table stores avg_order_value per day. To report monthly AOV, what should you compute?
- [ ] AVG(avg_order_value)
- [x] SUM(revenue) / SUM(orders) for the month
- [ ] MAX(avg_order_value)
> Averages are non-additive. Store the additive parts and divide at query time.

Q: Account balance per day is what kind of measure?
- [ ] Additive
- [x] Semi-additive: it can be summed across accounts, but not across days
- [ ] Non-additive
> Summing yesterday's and today's balance is meaningless. Use the last value or an average over time.

Q: Why give dimensions an "unknown" member with key -1?
- [x] So facts with missing or late dimension data still join and are counted
- [ ] To make joins faster
- [ ] Because NULL keys aren't allowed in Delta
> Inner joins to a missing dimension silently drop facts. An unknown member keeps totals right and makes the gap measurable.

Q: Why are fact_orders and daily_revenue materialized views rather than streaming tables?
- [ ] Materialized views are cheaper
- [x] Orders change status after landing, so results must be recomputed when upstream rows change
- [ ] Streaming tables can't have comments
> Streaming tables never revisit processed rows. Cancellations must flow through to gold.
```

## Checklist
- [ ] Write the four-step design (process, grain, dimensions, facts) for the orders star in your notes
- [ ] Add `03_gold.sql` with `dim_date`, `dim_product`, `dim_customer`, `fact_orders` and `daily_revenue` and run the pipeline
- [ ] Run the five model tests and explain each result
- [ ] Show the correct vs. wrong AOV calculation and explain the difference
- [ ] Answer "revenue by tier at time of order by category" across the star
- [ ] Add the gold design decisions to your Project 2 README draft
