---
id: p3-git
title: Working like a team: Git folders, branches, pull requests and code review
week: 9
minutes: 90
type: lesson
workspace: Workspace=/browse
---
On a data team, nobody edits production code directly. Every change, including SQL, pipeline definitions and job YAML, goes through a **branch → pull request (PR) → review → merge → automated deploy** cycle. Your first week will include your first PR. This lesson makes sure it isn't also your first time doing one.

## The flow

```mermaid
flowchart LR
  M["main (deployed to prod)"] -->|"git checkout -b feat/quarantine-reasons"| B["feature branch"]
  B --> C["commits: small, focused"]
  C --> P["pull request: description, evidence"]
  P --> R{"review + CI checks"}
  R -->|"changes requested"| C
  R -->|"approved + green"| MG["merge (squash)"]
  MG --> D["CI deploys main to prod"]
```

## Git folders in Databricks

A **Git folder** is a clone of a remote repository (GitHub, GitLab, Azure DevOps, Bitbucket) inside your workspace. You set yours up in Week 0. From the Git folder's **branch dialog** you can:
- create and switch branches
- see changed files and diffs
- commit and push, pull, and resolve simple merge conflicts

Notebooks are stored in Git as **source files** (`.py` with `# Databricks notebook source` markers, or `.sql`/`.ipynb`), so diffs are readable.

> **Tip:** Turn on **"Show outputs"** in the commit dialog only if you mean to. By default, notebook outputs aren't committed, which keeps data out of Git. Never commit tokens, sample PII or data files.

Many engineers use **both**: the Databricks UI for exploration, and VS Code with the Databricks extension or Databricks Connect for larger refactors and tests. Both push to the same repo.

## Practise the cycle on your flagship

1. In your Git folder, create the branch `feat/quarantine-reason-codes`.
2. Make a small, real change. For example, in `01_orders.sql`, split `'unparseable timestamp'` into two reasons: `'bad order_ts'` and `'bad updated_ts'`.
3. Run the pipeline in development mode and check the quarantine reasons.
4. Commit with a good message and push.
5. On GitHub, open a pull request into `main` with the template below.
6. Review your own PR in the GitHub diff view as if it were someone else's: would you approve it?
7. **Squash and merge**, then pull `main` in the Git folder.

## Commit messages and PR descriptions that reviewers love

Good commit message:

```text
Split timestamp quarantine reason into order_ts / updated_ts

The generic "unparseable timestamp" reason made it impossible to tell
which source field was broken. No change to which rows are dropped.
```

The first line is under ~70 characters and in the imperative ("Split…", not "Split stuff"). The body explains **why**.

PR description template:

```markdown
## What
Split the quarantine reason for timestamps into two codes.

## Why
On-call couldn't tell which field was malformed (see ticket DATA-123).

## How I tested
- Ran orders_pipeline in dev: 12 rows now show 'bad updated_ts', 0 'bad order_ts'
- Quarantine total unchanged (312 before and after)
- quality_check passes

## Risk / rollout
Changes a value in silver.orders_quarantine._dq_reason. The pipeline-health
dashboard groups by reason, so it will show two series instead of one. No other consumers (checked lineage).
```

**How I tested** with real numbers and **Risk** with lineage checked are what make a junior's PR look senior.

## Reviewing other people's code

You'll be asked to review PRs early, often within your first month. A checklist for data code:

- **Correctness:** joins on the right keys? Fan-out possible? NULL handling (`<=>`)? Time zones?
- **Idempotency:** what happens if this runs twice? Append vs. MERGE vs. `replaceWhere`.
- **Grain:** does the output table's grain match its comment?
- **Performance:** filters before joins? Broadcast-able sides? Python UDFs avoidable?
- **Data quality:** new columns validated? Quarantine updated?
- **Compatibility:** renamed or removed columns break downstream? Check lineage.
- **Tests and evidence:** is there a test or a before/after count?

Write comments as **questions or suggestions with reasons**: "Could this join fan out if a customer has two current rows? Maybe add `AND is_current`." Prefix optional points with "nit:".

## Branching models

| Model | How | Common in |
|---|---|---|
| **Trunk-based / GitHub flow** | Short-lived feature branches off `main`; merge often; `main` deploys | Most data teams |
| **Release branches** | `main` → `release/2026-03` → prod | Regulated or slower-release environments |
| **Environment branches** (`dev`, `staging`, `main`) | Promote by merging between them | Older setups; often discouraged because branches drift |

Your portfolio uses GitHub flow: branches off `main`, PRs, and CI deploying `main` (Phase 3).

## Merge conflicts

Conflicts happen when two branches change the same lines. Resolve them by editing the file to the intended final content, removing the `<<<<<<<`/`=======`/`>>>>>>>` markers, then committing. Simple conflicts can be resolved in the Git folder UI. Complex ones are easier locally in VS Code. To reduce them, keep PRs small and pull `main` often.

> **On the job:** Small PRs get reviewed in hours; huge ones sit for days. Aim for PRs a reviewer can understand in 10 minutes. If a feature is big, land it in steps behind a parameter or in a new table nobody reads yet.

> **Common mistake:** Developing directly on `main` in a Git folder "just for a quick fix", then pushing. It bypasses review and CI. Many teams block direct pushes to `main` with branch protection, and you should turn that on in your portfolio repo too.

```quiz
Q: What should a PR description always include for a data change? (choose all that apply)
- [x] Why the change is needed
- [x] How you tested it, with numbers
- [x] Risk and affected downstream consumers
- [ ] The full notebook output
> Evidence and impact analysis are what reviewers need to approve with confidence.

Q: Your PR renames a gold column. What should you check before merging?
- [x] Lineage: which dashboards, jobs and tables read that column
- [ ] Nothing, Delta handles renames
- [ ] Only that the pipeline still runs
> Renames break consumers. Check lineage and coordinate, or add the new column alongside the old one first.

Q: Which branching model do most data teams use?
- [ ] Long-lived dev/staging/main branches
- [x] Short-lived feature branches merged to main via PRs (GitHub flow / trunk-based)
- [ ] Everyone commits to main
> Short-lived branches with CI on PRs keep integration simple.
```

## Checklist
- [ ] Create a feature branch in your Git folder
- [ ] Make a small flagship change and test it in development mode
- [ ] Commit with a good message, push, and open a PR with What/Why/How tested/Risk
- [ ] Review your own PR with the checklist, then squash and merge
- [ ] Turn on branch protection for `main` in your portfolio repo
