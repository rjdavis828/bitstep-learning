---
id: job-first-90
title: "How data teams actually work: tickets, stakeholders and your first 90 days"
week: 13
minutes: 90
type: lesson
---
Technical skills get you hired. **How you work** decides whether you thrive. This lesson is the unwritten manual: how work arrives, how it's planned, how you communicate, and what a strong first 90 days looks like on a Databricks data team.

## Who's who on a data team

| Role | What they own | What they need from you |
|---|---|---|
| **Data engineer** | Ingestion, pipelines, tables, reliability, cost | Clean PRs, documented tables, on-call help |
| **Analytics engineer** | Gold models, metric definitions, semantic layer | Stable silver tables, clear grain, change notices |
| **Data analyst** | Dashboards, ad-hoc analysis, stakeholder questions | Trustworthy, documented gold tables |
| **Data scientist / ML engineer** | Models, features, experiments, ML pipelines | Point-in-time-correct data, feature tables |
| **Platform / infra engineer** | Workspaces, Unity Catalog setup, compute policies, CI/CD | Following conventions; tagging; least privilege |
| **Data product owner / manager** | Priorities, roadmap, stakeholder alignment | Honest estimates and early warnings |
| **Stakeholders** (finance, marketing, ops) | Business decisions | Correct numbers, on time, explained simply |

## How work arrives

```mermaid
flowchart LR
  R["Request: Slack message, meeting, ticket"] --> T["Ticket: problem, acceptance criteria, priority"]
  T --> P["Sprint planning / backlog grooming"]
  P --> W["You: clarify → design → build in dev → PR"]
  W --> RV["Code review + CI"]
  RV --> D["Deploy (CI) → verify in prod"]
  D --> C["Close ticket with evidence; tell the requester"]
```

Most teams use **Jira, Linear or Azure Boards**, with 1–2 week **sprints**:
- **Stand-up** (daily, 15 minutes): yesterday, today, **blockers**. Say blockers early, because that's the whole point.
- **Planning**: the team picks tickets for the sprint. You'll be asked to **estimate** (story points or t-shirt sizes).
- **Review/demo**: show what shipped.
- **Retro**: what to improve.

## Writing and working tickets

A good ticket (write yours like this, and ask for this when you receive bad ones):

```markdown
**Title:** Add `cancelled_orders` to gold.daily_revenue

**Problem:** Ops can't see cancellations per day; they export to Excel weekly.
**Acceptance criteria:**
- [ ] gold.daily_revenue has `cancelled_orders` (count of orders with status = 'cancelled', by order date)
- [ ] Backfilled for all history; reconciles with silver.orders
- [ ] Dashboard "Orders" page shows it as a line next to net orders
- [ ] Column has a comment
**Out of scope:** returns; cancellation reasons.
**Stakeholder:** Priya (Ops). **Priority:** P2.
```

When you pick up a ticket:
1. **Restate** it in your own words in a comment. Misunderstandings die cheaply here.
2. **Find the data**: lineage, existing tables, owners.
3. **Ask** the questions that would change the design (grain, definitions, freshness, history). See the next lesson.
4. **Estimate and flag risk**: "~2 days; risk: history before 2024 lacks status timestamps".
5. Build, open the PR with evidence, **close the loop** with the requester.

## Estimating without embarrassing yourself

Juniors underestimate because they only count coding. Count everything:

| Part | Often forgotten |
|---|---|
| Understanding the data | Exploring, finding owners, edge cases |
| Building | |
| Testing | Unit tests, reconciliation, data checks |
| Backfill | Historical data, runtime, cost |
| Review | Feedback rounds |
| Deploy and verify | Watching the first prod run |
| Communication | Docs, telling stakeholders |

Then **double your first instinct** for anything touching data you haven't seen before. Re-estimate out loud when you learn something new: "this is bigger than I thought because X; options are A or B".

## Communicating like a senior

- **Bottom line up front.** "The revenue dip on Mar 3 is a data issue, not real: a late file. Fixed by 2 pm." Then details.
- **Numbers, not adjectives.** "Pipeline is 40% slower since Tuesday (12 → 17 min)", not "kind of slow".
- **Say when you're stuck**: after ~30–60 minutes of real effort (or sooner if it's blocking others). Ask with context: what you tried, what you expected, what happened.
- **Write things down.** Decisions in the ticket or PR, not just in a call.
- **Never surprise a stakeholder.** If a dashboard number will change because of your fix, tell them **before** they notice.

> **On the job:** The most valued junior isn't the one who knows the most. It's the one who **closes loops**: tickets updated, requesters told, docs written, and "I said I'd do it by Thursday and I did, or told you Tuesday that I couldn't".

## On-call and incidents

Many data teams have an **on-call rotation**: one person watches pipeline alerts that week. Expect to shadow within your first month.

When something breaks:
1. **Acknowledge** the alert, so others know someone's on it.
2. **Assess impact**: which tables or dashboards are wrong or stale? Who uses them?
3. **Communicate early**: "orders_daily failed at 06:10; revenue dashboard is stale since yesterday; investigating; next update 09:00".
4. **Mitigate first, fix properly second**: repair-run, or roll back, then find the root cause.
5. **Postmortem** (blameless) for significant incidents: timeline, root cause, what we'll change.

The debugging playbook and observability lessons give you the technical side.

## Your first 90 days

| Window | Goals | Concrete outputs |
|---|---|---|
| **Days 1–30: learn** | Access set up; understand the platform map: sources → bronze → silver → gold → consumers; meet stakeholders | A personal "platform map" diagram; 1–3 small PRs merged (docs, a test, a small fix); shadowed on-call |
| **Days 31–60: contribute** | Own small tickets end to end; review others' PRs; know the top 10 tables cold | A feature shipped with a backfill; a runbook improved; first on-call shift with backup |
| **Days 61–90: own** | Own a pipeline or domain; suggest improvements with evidence | One improvement proposal with numbers (cost, reliability, quality); independent on-call |

Questions to ask in your first two weeks (write the answers down):
- Which tables and dashboards matter most, and to whom?
- How do changes get to production? (Bundles? Terraform? Who approves?)
- What breaks most often, and what's the on-call runbook?
- How are catalogs, schemas and environments organized?
- What does "done" mean here: tests, docs, reviews?
- Who do I ask about source system X?

> **Common mistake:** Spending your first month silently reading code. Make a small, safe PR in week one (fix a typo in docs, add a missing column comment, add a test). It teaches you the whole delivery path, and people learn your name.

```quiz
Q: You've been stuck on a pipeline bug for 45 minutes with no progress. Best move?
- [ ] Keep going alone, so you don't look junior
- [x] Ask a teammate, explaining what you tried, what you expected and what happened
- [ ] Rewrite the pipeline from scratch
> Asking with context is a skill. Spinning silently for days is the real junior mistake.

Q: Your fix will change last month's revenue on the CFO's dashboard. When do you tell the stakeholder?
- [x] Before the change is deployed, with the old number, the new number and why
- [ ] After they notice
- [ ] Never, because the new number is correct
> No surprises. Trust in data is lost when numbers change without explanation.

Q: Which is the strongest stand-up update?
- [ ] "Working on the pipeline stuff, it's going OK"
- [x] "Finished the backfill for cancelled_orders; today: dashboard update; blocked on access to the ops schema. Who can grant it?"
- [ ] "Still investigating"
> Specific progress, today's plan and an explicit blocker with an ask.
```

## Checklist
- [ ] Rewrite one of your flagship tasks as a ticket with acceptance criteria and out-of-scope items
- [ ] Estimate a feature, listing every part (exploration, tests, backfill, review, deploy, comms)
- [ ] Write a "bottom line up front" status update for a fictional pipeline incident
- [ ] Draft your own 30/60/90-day plan for your target role
- [ ] Write down the six first-week questions and add three of your own
