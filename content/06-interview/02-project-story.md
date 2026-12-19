---
id: int-story
title: Telling your flagship project's story
week: 10
minutes: 120
type: interview
---
"Walk me through a project you're proud of" is in almost every interview. Prepare a **2-minute version** and be ready to go deeper on any part.

## Structure

1. **Problem** (15 s): who needed what, and why it mattered.
2. **Design** (45 s): sources → bronze/silver/gold → serving, plus orchestration and deployment. Name the 2–3 key decisions and *why* you made them.
3. **What broke** (30 s): a real problem, how you found it, how you fixed it. Use numbers if you can.
4. **Result** (15 s): what works now, and the measurable outcome.
5. **At scale** (15 s): what you'd change at 100× the data or with a team of 10.

## Fill this in

```text
Problem:     ____________________________________________
Design:      ____________________________________________
Decision 1:  I chose ________ over ________ because ________
Decision 2:  I chose ________ over ________ because ________
What broke:  ____________________________________________
How I knew:  ____________________________________________
Fix:         ____________________________________________
Result:      ____________________________________________
At 100×:     ____________________________________________
```

## An example, filled in

```text
Problem:     An online store needed trustworthy daily revenue and customer-tier analysis from messy order and customer feeds.
Design:      Auto Loader → declarative pipeline: bronze (raw) → silver (expectations + quarantine,
             SCD1 orders, SCD2 customers via AUTO CDC) → gold star schema → dashboard. Orchestrated by a job
             with a quality gate; deployed with bundles and GitHub Actions.
Decision 1:  I chose materialized views over streaming tables for gold because orders change status after landing.
Decision 2:  I chose a point-in-time join to SCD2 customers over current attributes, so revenue by tier reflects the tier at order time.
What broke:  Re-sent files created duplicate orders; revenue was 3% high on two days.
How I knew:  The reconciliation check in the quality gate failed.
Fix:         Dedupe by (order_id, updated_ts) in AUTO CDC sequencing; added a grain test.
Result:      Pipeline reconciles to the cent daily; 312 bad records/day quarantined with reasons; CI deploys on merge.
At 100×:     Cluster fact_orders by date, keep everything incremental, move to CDC from the source DB, add cost tags and alerts.
```

## Follow-ups you should expect

- "How would you monitor this in production?"
- "What happens if a file arrives twice? Late? Malformed?"
- "How would this scale to 100× the data?"
- "What would you do differently if you started over?"
- "How did you test it?"
- "Why a declarative pipeline instead of notebooks with MERGE?" (Answer: managed orchestration, expectations, AUTO CDC handling ordering and deletes, lineage. Notebooks give more control for unusual logic.)
- "What does `SEQUENCE BY` do, and what if two updates have the same timestamp?" (Answer: ordering for CDC; add a tie-breaker, which is why the flagship uses `STRUCT(updated_ts, _source_file)`.)

## Checklist
- [ ] Write the 2-minute version of your flagship story
- [ ] Write answers to the five follow-up questions
- [ ] Record yourself telling it and get it under 2 minutes
- [ ] Prepare a "what broke" story with numbers
