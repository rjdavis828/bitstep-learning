---
id: p5-job-search
title: "Running your job search: targeting, applications, take-homes and offers"
week: 16
minutes: 180
type: lesson
---
A job search is a pipeline too. It has a funnel, and conversion rates you can measure and improve. Treat it with the same discipline as your projects.

## The funnel

```mermaid
flowchart LR
  T["Target list: 40–80 companies using Databricks"] --> A["Applications + referrals"]
  A --> S["Recruiter screens"]
  S --> TE["Technical rounds: SQL/PySpark, take-home, system design"]
  TE --> F["Final / behavioural"]
  F --> O["Offer"]
```

Track it in a simple table (a spreadsheet, or a Delta table if you like the irony): company, role, date applied, source (referral, posting, recruiter), stage, next step, notes. After 20–30 applications, look at the conversion rates:
- **Low response rate?** Fix targeting, resume keywords and referrals.
- **Screens but no technical passes?** Practise more problems (Interview prep phase).
- **Technical passes but no offers?** Work on behavioural stories and communication.

## Targeting: where Databricks skills are wanted

- **Job boards:** search "Databricks", "Delta Lake", "Lakeflow", "Unity Catalog", "PySpark" combined with your track's title. Read 20 postings and list the skills that repeat. That's your keyword list.
- **Company types:**
  - mid-size and large companies modernizing their data platforms
  - consultancies and Databricks partners: they hire juniors and train them, and are a strong entry path
  - SaaS companies
  - financial services, retail and healthcare: heavy Databricks users
- **Titles to search:** Data Engineer, Analytics Engineer, BI/Data Analyst (Databricks SQL), ML Engineer, Data Platform Engineer, Databricks Developer/Consultant.
- **Seniority:** apply for junior, associate and "Data Engineer I/II" roles. Apply to roles asking for "2–3 years" if you match most of the skills: your projects count as experience when you can talk about them in depth.

## Referrals beat applications

A referral can multiply your chance of a screen. You don't need to know people already:
- Comment thoughtfully on posts by data engineers at target companies. Share your project posts (Phase 6).
- Join the Databricks community forums, local data meetups, and user groups. Ask good questions, answer beginners' questions.
- A short, specific message works:

```text
Hi Sam, I saw your post about migrating to Unity Catalog at Acme. I just built a
lakehouse project with AUTO CDC and Asset Bundles (link) and I'm applying for the
Data Engineer role on your team. Would you be open to a 15-minute chat about how
your team works? Happy to work around your schedule.
```

Ask for **advice and a conversation**, not a job. Referrals follow naturally.

## Take-home assignments

Many data roles give a take-home: "here's a dataset, build a small pipeline/analysis in 3–4 hours". Treat it like a mini Project 1:

1. **Clarify** ambiguous requirements by email. Asking good questions is part of the test.
2. **Time-box** it. Respect the stated time; explain what you'd do with more.
3. Deliver:
   - working code
   - a **README** (how to run, assumptions, decisions)
   - **data quality checks**
   - a few **tests**
   - a short "next steps"
4. **Show judgment:** idempotency, NULL handling, grain, why you chose MERGE vs. overwrite. These separate you from the many submissions that "just work on the happy path".
5. Be ready to **walk through it live** and extend it. Know every line.

## The interview loop for Databricks roles

| Round | What they test | Prepare with |
|---|---|---|
| Recruiter screen | Motivation, basics, logistics | Your 60-second pitch (below) |
| SQL / coding | Joins, windows, dedupe, aggregates; PySpark transformations | Interview practice drill bank |
| Concepts | Spark internals, Delta, streaming, UC, performance | Concept questions lesson |
| System design | Design a pipeline/platform end to end | System design lesson |
| Project deep dive | What you built, decisions, failures | Project story + your READMEs |
| Behavioural | Collaboration, ownership, conflict, learning | Behavioural lesson (STAR stories) |

**Your 60-second pitch** (write it, then say it out loud until it's natural):

> "I'm a data engineer focused on the Databricks lakehouse. I recently built an end-to-end orders platform: Auto Loader ingestion, a declarative pipeline with SCD Type 2 and data quality expectations, a star schema with a dashboard. It's deployed with Asset Bundles and CI/CD, with unit tests and a quality gate. I'm certified as a Databricks Data Engineer Associate. Before that I [previous role], where I [relevant strength: automation, analysis, stakeholders]. I'm looking for a team where I can own pipelines and grow toward platform work."

## Offers

- Ask for the full picture in writing: base pay, bonus, equity, benefits, title, level, remote policy, start date.
- Research market ranges for the title and location (salary surveys, levels.fyi-style sites, recruiters) **before** the conversation. It's normal to ask whether there's flexibility, politely and with reasons (other processes, market data). Decide what matters to you beyond pay: learning, mentorship, the tech stack, team quality.
- Compare offers on **growth** too: a team with strong senior engineers and real production systems can be worth more over two years than a slightly higher salary with no mentorship.

> **On the job:** Your first role is about **learning velocity**. In interviews, ask:
> - "What would my first 90 days look like?"
> - "How do you review code and deploy?"
> - "Who would I learn from?"
> - "What's broken that you'd want me to help fix?"
>
> The answers tell you a lot about whether you'll grow there.

```quiz
Q: After 30 applications you've had 1 recruiter screen. What should you change first?
- [x] Targeting, resume keywords and referrals, because the problem is at the top of the funnel
- [ ] Practise system design
- [ ] Learn a new tool
> Measure the funnel and fix the stage that's leaking.

Q: What makes a take-home stand out? (choose all that apply)
- [x] A README with assumptions and decisions
- [x] Data quality checks and tests
- [x] Handling of edge cases like duplicates and NULLs
- [ ] Using as many tools as possible
> Judgment and clarity beat tool count.
```

## Checklist
- [ ] Build a target list of at least 40 companies and a tracking table
- [ ] Extract the top 15 keywords from 20 job postings and check your resume against them
- [ ] Write and rehearse your 60-second pitch
- [ ] Send five thoughtful outreach messages to people at target companies
- [ ] Do a timed 3-hour practice take-home (e.g. a new dataset from `samples`) with README, checks and tests
