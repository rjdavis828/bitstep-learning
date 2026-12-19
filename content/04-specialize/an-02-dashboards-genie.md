---
id: p4-an-genie
title: Genie spaces that answer correctly, and dashboards executives use
week: 11
minutes: 150
type: lesson
track: analyst
workspace: SQL editor=/sql/editor
---
## Genie: natural-language Q&A over your data

A **Genie space** lets business users ask questions in plain English. Genie writes SQL against the tables or metric views you give it, runs it, and shows the answer with the SQL. Its quality depends almost entirely on **how well you set it up**, which makes "Genie space curator" an analyst skill companies now hire for.

```mermaid
flowchart LR
  Q["Business question: 'net revenue by tier last month'"] --> G["Genie"]
  subgraph Knowledge["What you curate"]
    T["Tables / metric views + comments"]
    I["Instructions (business rules)"]
    X["Example SQL queries"]
    FN["SQL functions (trusted logic)"]
  end
  Knowledge --> G
  G --> S["Generated SQL"] --> A["Answer + chart"]
  A --> FB["Feedback 👍/👎 and benchmarks"]
  FB -->|"you improve"| Knowledge
```

## Build the space

1. In the sidebar, choose **Genie → New**. Add the **metric view** `workspace.gold.orders_metrics`, plus `fact_orders` and `dim_customer` for detail questions. **Fewer, well-documented sources beat many.** Five or fewer is a good start.
2. **Instructions:** business rules in plain language:
   - "Revenue means net revenue (excludes cancelled and returned orders) unless the user says gross."
   - "Weeks start on Monday. 'Last month' means the previous full calendar month."
   - "AOV means average order value = net revenue / net orders. Use the avg_order_value measure."
   - "Customer tier means the tier at the time of the order."
3. **Example SQL queries:** 5–10 questions you expect, with the exact SQL. Genie learns patterns and joins from these. For example:
   - "Net revenue by customer tier last month"
   - "Week-over-week net revenue growth"
   - "Top 5 categories by AOV in the last 28 days"
4. **SQL functions:** for logic that must always be exact, register a UC function and add it to the space. For example, a function returning the fiscal quarter for a date.
5. **Comments:** check that every column Genie might use has a clear comment. Genie reads them.

## Benchmarks: measure accuracy like an engineer

"It seems to work" isn't good enough for stakeholders. Genie has a **Benchmarks** feature: you store questions with the **expected SQL answer**, run them all, and get an accuracy score.

1. Write 15 benchmark questions with gold-standard SQL. Mix easy ("total net revenue"), filtered ("…for gold tier in March"), comparative ("…vs. the month before") and ambiguous ("best customers").
2. Run the benchmark and **record the score** before tuning.
3. For each failure, decide what to fix:
   - a missing instruction ("best customers means top 10 by net revenue")
   - an example SQL
   - a column comment
   - a missing source
4. Re-run and record the score after. **Before/after accuracy is the number for your README.**

> **Tip:** When an answer is wrong, fix the **setup** (instructions, comments, examples), not the question. Users won't rephrase their questions to suit Genie. Check the space's monitoring/history to see real users' questions and thumbs-down feedback weekly.

**Ambiguity is the enemy.** When a question could mean two things, Genie guesses. Your instructions should settle common ambiguities ("best", "active", "last month", "revenue"), and tell Genie to ask for clarification when it can't.

## Dashboard polish: from working to executive-ready

Go back to your Phase 2 dashboard and raise the bar:
- **A KPI row** with comparison to the previous period (counter widget with a comparison value).
- **Built on the metric view**: rebuild at least the KPI row and one trend chart on `orders_metrics`, so the numbers match Genie exactly.
- **Cross-filtering**: clicking a bar filters the other charts.
- **Consistent formats**: currency with no decimals for big numbers, % with one decimal.
- **A text box** explaining definitions and linking to the metric view and Genie space.
- **A "Data as of" counter** and a scheduled email subscription.
- **Parameters** for drill-ins, e.g. a tier parameter used in a dataset's SQL with `:tier`.

A layout that works for most business dashboards:

```text
┌──────────────────────────────────────────────────────────────┐
│ Title · one-line definition · Data as of 2026-03-14 06:10   │
├──────────┬──────────┬──────────┬──────────┬─────────────────┤
│ Net rev  │ Net ords │ AOV      │ Cancel % │ Date / tier     │
│ ▲ 8% WoW │ ▲ 5%     │ ▲ 3%     │ ▼ 0.4pt  │ filters         │
├──────────┴──────────┴──────────┴──────────┴─────────────────┤
│ Net revenue by week (line)        │ Net revenue by tier (bar)│
├───────────────────────────────────┴──────────────────────────┤
│ Detail table: top categories, sortable                      │
└──────────────────────────────────────────────────────────────┘
```

> **On the job:** Before you publish a dashboard to executives:
> 1. Reconcile every KPI against a direct SQL query.
> 2. Get a stakeholder to read it **without you explaining**. Anything they ask about needs a label or definition.
> 3. Decide who maintains it and how they'll know when the data is stale.

> **Common mistake:** Giving Genie 25 raw tables "so it can answer anything". It picks the wrong joins and the wrong revenue column. Start with the metric view and two or three tables, and expand only when benchmarks show a need.

```quiz
Q: Genie keeps calculating revenue including cancelled orders. Best fix?
- [ ] Tell users to say "net revenue excluding cancelled"
- [x] Add an instruction defining revenue, and point it at the metric view's net_revenue measure
- [ ] Add more tables
> Fix the setup, not the question. Metric views make the definition unambiguous.

Q: How do you prove to a stakeholder that your Genie space is reliable?
- [ ] Show a few good answers in a demo
- [x] Run benchmark questions with expected answers, and report accuracy before and after tuning
- [ ] Enable it for everyone and wait for complaints
> Benchmarks turn "seems fine" into a measured accuracy number.

Q: Why build dashboard KPIs on the metric view instead of custom SQL per widget?
- [x] So the dashboard, Genie and other tools show the same governed numbers
- [ ] Metric views render faster charts
- [ ] Dashboards can't query tables
> One definition, used everywhere, ends the "which number is right" meetings.
```

## Checklist
- [ ] Create a Genie space over `orders_metrics` plus at most 2–3 gold tables
- [ ] Add instructions that settle revenue, weeks, "last month" and AOV
- [ ] Add at least 5 example SQL queries
- [ ] Create 15 benchmark questions, run them, and record accuracy before tuning
- [ ] Fix failures through instructions, examples and comments; re-run and record accuracy after
- [ ] Polish the dashboard: KPI row on the metric view, comparisons, definitions text box, "Data as of"
- [ ] Screenshot both for your README
