---
id: job-requirements
title: "From vague request to spec: requirements, grain, SLAs and data contracts"
week: 13
minutes: 90
type: lesson
---
"Can you get me a dashboard of customer activity?" is a typical request. Build exactly what was said, and you'll rebuild it three times. Data professionals who ask the right questions **first** look senior from day one.

## The requirements conversation

```mermaid
flowchart TB
  A["Vague request"] --> B["What decision will this support? Who uses it, and how often?"]
  B --> C["Definitions: what exactly is a 'customer', 'active', 'revenue'?"]
  C --> D["Grain: one row per what?"]
  D --> E["Freshness and history: how current? how far back? changes over time?"]
  E --> F["Quality: what's acceptable? what happens with bad data?"]
  F --> G["Written spec, confirmed by the requester"]
```

### Ten questions that prevent rework

1. **What decision will this support?** "Which regions to put sales reps in" leads to a very different table than "check yesterday's orders".
2. **Who will use it, and how?** Dashboard, export, an API, a model?
3. **Definitions:** what counts as a customer (signed up? purchased? not deleted?), active (logged in? paid?), revenue (gross? net? which currency, tax, refunds)?
4. **Grain:** one row per order? per order line? per customer per day?
5. **Time:** which timestamp: order, ship or payment date? Which time zone?
6. **Freshness:** how stale can it be? Hourly, daily by 8 a.m.?
7. **History:** current state only, or as it was at each point in time (SCD2)?
8. **Volume and growth:** rows per day now, and in a year?
9. **Quality:** what if a source is late or wrong: show stale data with a warning, or nothing?
10. **Access:** who may see it? Any PII? Regional restrictions?

You won't ask all ten every time, but **definitions, grain and freshness** you always ask.

## Write a one-page spec

```markdown
# Spec: Weekly active customers (WAC)

**Decision supported:** Marketing allocates retention budget by region weekly.
**Users:** Marketing leads (dashboard), Data science (table for churn model).

**Definition:** A customer is *active* in a week (Mon–Sun, UTC) if they placed ≥1 order
that wasn't cancelled. Test/internal accounts (domain @company.example) are excluded.

**Grain:** one row per region per week.     **Table:** gold.weekly_active_customers
**Columns:** week_start DATE, region STRING, active_customers BIGINT, new_active BIGINT

**Freshness:** complete for the previous week by Monday 08:00 UTC.
**History:** from 2024-01-01; customers counted in the region they lived in at order time (SCD2).
**Quality:** fails if any region has 0 actives; warns if WoW change > 40%.
**Access:** aggregated, no PII → all analysts.
**Open questions:** Should returned orders count? (asked Priya, 2026-03-02)
```

Send it to the requester and get a "yes" **before** building. The open-questions section is a feature, not a weakness.

## SLAs, SLOs and SLIs

| Term | Meaning | Example |
|---|---|---|
| **SLI** (indicator) | What you measure | Hours since `daily_revenue` was last refreshed |
| **SLO** (objective) | Your internal target | Fresh by 08:00 UTC on 99% of days |
| **SLA** (agreement) | A promise to consumers, often with consequences | Finance gets month-end numbers by day 2 |

Make freshness measurable. Two complementary SLIs for the flagship:

```sql
-- data freshness: how far behind is the newest data that reached gold?
SELECT MAX(order_date)                              AS latest_order_date,
       datediff(current_date(), MAX(order_date))    AS days_behind
FROM workspace.gold.daily_revenue;

-- landing freshness: when did the last source file arrive in bronze?
SELECT MAX(_ingested_at)                                                AS last_ingest,
       timestampdiff(HOUR, MAX(_ingested_at), current_timestamp())      AS hours_since_ingest
FROM workspace.bronze.orders_raw;
```

Freshness of the **data** is what consumers care about, not whether the job ran. A job can succeed while processing zero new files. Turn these queries into **SQL alerts** (see the observability lesson).

## Data contracts

A **data contract** is an agreement between a data **producer** (an app team, a source system, or you as the owner of a silver table) and its **consumers**. It covers what the data looks like, what it means, and how it may change. It turns "the upstream team renamed a column and broke everything" into a managed process.

```yaml
# contracts/orders_events.yaml
name: orders_events
owner: checkout-team (#checkout-eng)
description: One event per order status change from the checkout service.
delivery:
  location: /Volumes/prod/bronze/landing/orders   # JSON files, hourly
  freshness: new files at least hourly; complete by 01:00 UTC for the previous day
schema:
  - { name: order_id,    type: string,    required: true,  unique_with: updated_ts }
  - { name: customer_id, type: bigint,    required: true }
  - { name: status,      type: string,    required: true,  allowed: [placed, shipped, delivered, returned, cancelled] }
  - { name: quantity,    type: int,       required: true,  check: "> 0" }
  - { name: unit_price,  type: "decimal(10,2)", required: true }
  - { name: order_ts,    type: timestamp, required: true }
  - { name: updated_ts,  type: timestamp, required: true }
semantics:
  - updated_ts increases for each change of the same order_id
  - re-sent files may duplicate events; consumers dedupe on (order_id, updated_ts)
changes:
  additive: new optional columns allowed with 1 week notice
  breaking: renames, type changes, removals need 30 days notice and a versioned field/table
quality_checks: [required_fields_present, status_in_allowed, quantity_positive]
contacts: { producer: checkout-team, consumer: data-platform }
```

How contracts become **enforced**, not just documented:
- **Expectations** in your bronze → silver pipeline mirror the contract's checks, with violations quarantined.
- **Auto Loader schema evolution mode** decides what happens when new columns appear (`addNewColumns`, `rescue`).
- A CI check in the **producer's** repo validates sample payloads against the contract.
- **Comments and tags** in Unity Catalog carry descriptions and ownership.

## Handling change: backward-compatible evolution

| Change | Compatible? | How to roll it out |
|---|---|---|
| Add a nullable column | ✅ Yes | Add, document, tell consumers |
| Rename a column | ❌ Breaking | Add new column → both populated → consumers migrate → drop old (announced) |
| Change type (int → string) | ❌ Breaking | New column or new table version (`orders_v2`) |
| Change meaning (gross → net) | ❌ Breaking, and the most dangerous | New column name; never silently redefine |
| Remove a column | ❌ Breaking | Deprecate with a date; check lineage for readers |

> **On the job:** Before changing a table others read, open **Lineage** in Catalog Explorer and list the downstream jobs, dashboards and users. Put that list in your PR. "I checked lineage: 2 dashboards and 1 job read this column; owners notified" is what reviewers want to see.

> **Common mistake:** Silently changing a definition because the new one is "more correct" (switching revenue from gross to net in place). Every historical comparison breaks, and nobody knows why the numbers moved. Add a new, clearly named column, and announce it.

```quiz
Q: A stakeholder asks for "active customers per week". Which question matters most before building?
- [x] What exactly counts as "active" (and which week boundaries and time zone)?
- [ ] Which chart type they prefer
- [ ] Whether to use Python or SQL
> Definitions and grain drive everything else.

Q: The checkout team wants to rename customer_id to buyer_id in their events. What should a data contract require?
- [x] Advance notice and a migration period where both fields exist
- [ ] Nothing, Auto Loader handles renames
- [ ] The data team updates code the same day
> Renames are breaking changes: contracts make them planned instead of surprises.

Q: Which is an SLO?
- [ ] "Hours since last refresh"
- [x] "daily_revenue is fresh by 08:00 UTC on 99% of days"
- [ ] "Finance gets a refund if numbers are late"
> SLI = the measurement, SLO = the target, SLA = the promise to consumers.
```

## Checklist
- [ ] Answer the ten questions for one flagship gold table as if you were its requester
- [ ] Write a one-page spec for a new table (e.g. weekly active customers)
- [ ] Write a freshness SLI query for `gold.daily_revenue` and define an SLO
- [ ] Write a data contract YAML for the orders source and map each check to an expectation
- [ ] Describe how you'd roll out a column rename without breaking consumers
