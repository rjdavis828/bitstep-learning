---
id: w0-prereqs
title: Prerequisite check: SQL and Python
week: 0
minutes: 60
type: lesson
workspace: SQL editor=/sql/editor
---
Everything in this plan assumes **solid SQL** (joins, window functions, CTEs) and **basic Python**. Try these in the [SQL editor](ws:/sql/editor) before opening the solutions. If they take you more than 15 minutes each, spend this week on SQL practice before starting Phase 1.

The data is `samples.tpch`, a classic order-processing schema: `customer`, `orders`, `lineitem`, `nation`, `region`, `part`, `partsupp`, `supplier`. Order dates run from 1992 to 1998.

## 1. Join and aggregate

**Find the top 5 customers by total order value in 1997, with their nation name.**

<details><summary>Solution</summary>

```sql
SELECT c.c_name, n.n_name AS nation, ROUND(SUM(o.o_totalprice), 2) AS total
FROM samples.tpch.orders o
JOIN samples.tpch.customer c ON c.c_custkey = o.o_custkey
JOIN samples.tpch.nation   n ON n.n_nationkey = c.c_nationkey
WHERE o.o_orderdate >= DATE'1997-01-01' AND o.o_orderdate < DATE'1998-01-01'   -- a range, not YEAR(): lets the engine skip files
GROUP BY c.c_name, n.n_name
ORDER BY total DESC
LIMIT 5;
```
</details>

## 2. Top N per group

**For each nation, return its 3 biggest customers by lifetime order value.**

<details><summary>Solution</summary>

```sql
WITH customer_value AS (
  SELECT c.c_nationkey, c.c_name, SUM(o.o_totalprice) AS lifetime_value
  FROM samples.tpch.orders o
  JOIN samples.tpch.customer c ON c.c_custkey = o.o_custkey
  GROUP BY ALL
)
SELECT n.n_name, cv.c_name, ROUND(cv.lifetime_value, 2) AS lifetime_value
FROM customer_value cv
JOIN samples.tpch.nation n ON n.n_nationkey = cv.c_nationkey
QUALIFY ROW_NUMBER() OVER (PARTITION BY n.n_name ORDER BY cv.lifetime_value DESC) <= 3
ORDER BY n.n_name, cv.lifetime_value DESC;   -- qualify it: the output alias has the same name
```

`QUALIFY` filters on a window function without another CTE. A `ROW_NUMBER()` CTE plus `WHERE rn <= 3` is equally fine.
</details>

## 3. Running totals

**Monthly revenue for 1996 with a running year-to-date total.**

<details><summary>Solution</summary>

```sql
WITH monthly AS (
  SELECT DATE_TRUNC('MONTH', o_orderdate) AS month, SUM(o_totalprice) AS revenue
  FROM samples.tpch.orders
  WHERE o_orderdate >= DATE'1996-01-01' AND o_orderdate < DATE'1997-01-01'
  GROUP BY 1
)
SELECT month,
       ROUND(revenue, 0) AS revenue,
       ROUND(SUM(revenue) OVER (ORDER BY month ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW), 0) AS ytd
FROM monthly
ORDER BY month;
```
</details>

## 4. Customers who never ordered (anti-join)

**How many customers have never placed an order?**

<details><summary>Solution</summary>

```sql
SELECT COUNT(*) AS customers_without_orders
FROM samples.tpch.customer c
LEFT ANTI JOIN samples.tpch.orders o ON o.o_custkey = c.c_custkey;
-- equivalent: LEFT JOIN … WHERE o.o_orderkey IS NULL, or NOT EXISTS (…)
```

Avoid `NOT IN (SELECT o_custkey …)`: if the subquery returns a NULL, `NOT IN` returns no rows at all.
</details>

## 5. Period-over-period

**For each month of 1995, show revenue and the % change vs. the previous month.**

<details><summary>Solution</summary>

```sql
WITH monthly AS (
  SELECT DATE_TRUNC('MONTH', o_orderdate) AS month, SUM(o_totalprice) AS revenue
  FROM samples.tpch.orders
  WHERE o_orderdate >= DATE'1995-01-01' AND o_orderdate < DATE'1996-01-01'
  GROUP BY 1
)
SELECT month, ROUND(revenue, 0) AS revenue,
       ROUND(100 * try_divide(revenue - LAG(revenue) OVER (ORDER BY month),
                              LAG(revenue) OVER (ORDER BY month)), 1) AS pct_change
FROM monthly
ORDER BY month;
```
</details>

## 6. Python

**Without pandas, write `revenue_by_status(orders)`, which takes a list of dicts like `{"status": "F", "price": 10.5}` and returns a dict of total price per status, sorted by total, descending.**

<details><summary>Solution</summary>

```python
from collections import defaultdict

def revenue_by_status(orders):
    totals = defaultdict(float)
    for o in orders:
        totals[o["status"]] += o["price"]
    return dict(sorted(totals.items(), key=lambda kv: kv[1], reverse=True))

sample = [{"status": "F", "price": 10.5}, {"status": "O", "price": 3.0}, {"status": "F", "price": 1.5}]
print(revenue_by_status(sample))   # {'F': 12.0, 'O': 3.0}
```
</details>

## Checklist
- [ ] Solve the join + aggregate exercise without looking at the solution
- [ ] Solve the top-3-per-group exercise with a window function
- [ ] Solve the running-total exercise
- [ ] Solve the anti-join and period-over-period exercises
- [ ] Solve the Python exercise
- [ ] If any felt hard, schedule extra SQL/Python practice before Phase 1
