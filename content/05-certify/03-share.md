---
id: p5-share
title: Blog posts, a walkthrough video, and your resume
week: 16
minutes: 300
type: lesson
---
Projects that nobody sees don't get you interviews. Spend this lesson making them visible.

## One post per project

A structure that works on LinkedIn or a blog:

1. **Hook.** The problem in one sentence. *"NYC taxi data says cash riders don't tip. They do; the data just can't see it."*
2. **What you built.** Three bullets and one diagram.
3. **One thing that went wrong** and how you fixed it. This is the part people read.
4. **What you learned.**
5. **Link** to the repo.

## A 3–5 minute walkthrough video of the flagship

| Time | Show |
|---|---|
| 0:00–0:30 | The problem and the final dashboard |
| 0:30–1:30 | Architecture diagram: bronze → silver → gold, orchestration |
| 1:30–3:00 | Pipeline graph, an expectation catching bad data, the job run |
| 3:00–4:00 | Bundle + CI: a PR, tests passing, deploy |
| 4:00–4:30 | What you'd do at 100× scale |

Record your screen with Loom or QuickTime. Show **your real workspace**, not slides.

## Resume

For each project, write one bullet in the form **"Built X using Y, which resulted in Z"**, with numbers. For example: "Built an incremental lakehouse pipeline (Auto Loader, Lakeflow, Delta) with CI/CD via Asset Bundles; cut bytes scanned 95% with liquid clustering."

More examples by track:
- **DE:** "Implemented SCD Type 2 customer history with AUTO CDC, handling out-of-order updates and deletes; added a quality gate (grain, reconciliation, freshness) that blocks bad data before dashboards."
- **Analyst:** "Defined 10 governed metrics in a Unity Catalog metric view; raised Genie benchmark accuracy from 60% to 90% through instructions and example SQL."
- **ML:** "Built a churn model with point-in-time features and time-based validation (PR-AUC 0.41 vs. 0.04 baseline); deployed monthly batch scoring with champion/challenger promotion and PSI drift monitoring."

Resume rules for career changers and juniors:
- **One page.** Projects section above education if you lack data experience.
- **Mirror the job post's words** (Databricks, Delta Lake, PySpark, Unity Catalog, Lakeflow, CI/CD) where they're true. Many companies filter by keywords.
- **Link the repo** next to each project and put GitHub and LinkedIn at the top.
- Previous non-data jobs still count: pick the bullets that show **ownership, analysis, automation or stakeholder work**.

## Checklist
- [ ] Publish one post per project
- [ ] Record a 3–5 minute walkthrough of the flagship
- [ ] Pin the portfolio repo on GitHub and link it from LinkedIn
- [ ] Update your resume with the projects and certification
