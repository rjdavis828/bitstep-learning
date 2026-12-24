---
id: w0-prereqs
title: Prerequisite check: SQL and Python
week: 0
minutes: 60
type: lesson
workspace: SQL editor=/sql/editor
---
Everything in this plan assumes **solid SQL** (joins, window functions, CTEs) and **basic Python**. Try these in the [SQL editor](ws:/sql/editor) before opening the solutions. If you get stuck, open the hint: that also unlocks the solution. If they take you more than 15 minutes each, spend this week on SQL practice before starting Phase 1.

The data is `samples.tpch`, a classic order-processing schema: `customer`, `orders`, `lineitem`, `nation`, `region`, `part`, `partsupp`, `supplier`. Order dates run from 1992 to 1998.

## 1. Join and aggregate

**Find the top 5 customers by total order value in 1997, with their nation name.**

<details><summary>Hint</summary>

You should get 5 rows. This is the top 5 overall, so one sorted result is enough.

1. The order value, the customer name and the nation name live in three different tables. Which key links each pair?
2. Keep only the 1997 orders *before* you add anything up.
3. Total per customer, sort from biggest to smallest, and keep the first 5.
</details>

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

<details><summary>Hint</summary>

"For each nation" means 3 customers **per nation**: 25 nations × 3 = 75 rows. If you got 3 rows, you found the top 3 worldwide, because `LIMIT` applies once to the whole result.

1. Total the order value for each customer.
2. Rank the customers *within* their nation. Which kind of function can restart its count for every nation?
3. Keep ranks 1 to 3.
</details>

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

<details><summary>Hint</summary>

You should get 12 rows, and December's running total should equal the whole year's revenue.

1. First get one row per month. Which function turns a date into the first day of its month?
2. Then add the running total on top of those 12 rows. A CTE keeps the two steps apart.
3. An aggregate like `SUM` can also run over a window. What does it need to know to add up "this month and every month before it"?
</details>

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

<details><summary>Hint</summary>

You should get a single number. An inner join can't find these customers, because it drops everyone without a match.

1. Start from `customer`, not `orders`: the people you want don't appear in `orders` at all.
2. Keep only the customers with *no* matching order. There are several ways to say this in SQL, and the heading names one of them.
3. Count what is left.
</details>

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

<details><summary>Hint</summary>

You should get 12 rows. If you only read 1995 orders, January's change is `NULL`, because it has no previous month to compare with.

1. Start as in question 3: one row per month.
2. Each row now needs a value from the row before it. Which window function looks back one row?
3. % change = 100 × (this month − previous month) ÷ previous month.
</details>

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

<details><summary>Hint</summary>

Try it on three orders: `F` 10.5, `O` 3.0 and `F` 1.5 should give `{'F': 12.0, 'O': 3.0}`.

1. Loop over the orders once, adding each price to a running total for its status. What should happen the first time you see a status?
2. Sort the (status, total) pairs by the total, not by the status. `sorted()` can take a function that picks what to sort by.
3. Turn the sorted pairs back into a dict. Dicts keep the order you insert things in.
</details>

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
