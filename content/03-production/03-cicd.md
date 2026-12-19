---
id: p3-cicd
title: CI/CD with GitHub Actions: test on every PR, deploy on merge
week: 10
minutes: 150
type: lesson
---
The goal: **every pull request runs your tests and validates the bundle, and every merge to `main` deploys to prod.** No human deploys prod from a laptop. That gives you three things interviewers and managers care about:
- every prod change was reviewed
- every prod change was tested
- every deploy is reproducible from Git

## The pipeline you'll build

```mermaid
flowchart LR
  PR["Pull request opened / updated"] --> T["unit tests (pytest, local Spark)"]
  PR --> V["bundle validate -t dev"]
  T --> G{"all green?"}
  V --> G
  G -->|"required check"| M["merge to main"]
  M --> T2["unit tests again"]
  T2 --> D["bundle deploy -t prod (one at a time)"]
  D --> R["bundle run smoke test (optional)"]
```

## Credentials: from good enough to best practice

CI needs to authenticate to Databricks without a human. From least to most secure:

| Method | Secret stored in GitHub | Use |
|---|---|---|
| Personal access token (PAT) | Long-lived token tied to **you** | Portfolio projects only |
| Service principal + OAuth secret (M2M) | Client ID + client secret | Common in companies |
| **Service principal + GitHub OIDC (workload identity federation)** | **Nothing long-lived**: GitHub issues a short-lived token per run, and Databricks trusts it via a federation policy | Best practice |

For your portfolio, a short-lived PAT is fine:

1. In Databricks, open **Settings → Developer → Access tokens** and generate a token with a short lifetime (e.g. 30–90 days), described as "github-ci".
2. In GitHub, open **Settings → Secrets and variables → Actions** and add:
   - `DATABRICKS_HOST`: your workspace URL
   - `DATABRICKS_TOKEN`: the token

In your README, write one sentence on how a team would do it: "In production I'd use a service principal with GitHub OIDC federation, so no long-lived secret exists, and the prod target would `run_as` that service principal." Interviewers notice.

> **Warning:** A token is a password. Never print it, commit it, or paste it into a notebook. If one leaks (say it ends up in a commit), **revoke it immediately** in Settings, then rotate. Deleting the commit isn't enough: Git history and forks keep it.

## `.github/workflows/ci.yml`

At the **repo root** (GitHub only reads workflows from there):

```yaml
name: ci

on:
  pull_request:
    paths: ["02-lakehouse-pipeline/**", ".github/workflows/ci.yml"]
  push:
    branches: [main]
    paths: ["02-lakehouse-pipeline/**", ".github/workflows/ci.yml"]

defaults:
  run:
    working-directory: 02-lakehouse-pipeline

jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-python@v5
        with:
          python-version: "3.11"
          cache: pip
          cache-dependency-path: 02-lakehouse-pipeline/requirements-dev.txt
      - uses: actions/setup-java@v4
        with:
          distribution: temurin
          java-version: "17"
      - run: pip install -r requirements-dev.txt
      - run: pytest -q

  validate:
    if: github.event_name == 'pull_request'
    runs-on: ubuntu-latest
    env:
      DATABRICKS_HOST: ${{ secrets.DATABRICKS_HOST }}
      DATABRICKS_TOKEN: ${{ secrets.DATABRICKS_TOKEN }}
    steps:
      - uses: actions/checkout@v4
      - uses: databricks/setup-cli@main      # in a team, pin this to a release tag
      - run: databricks bundle validate -t dev
      - run: databricks bundle validate -t prod

  deploy:
    needs: test
    if: github.event_name == 'push' && github.ref == 'refs/heads/main'
    runs-on: ubuntu-latest
    concurrency:
      group: deploy-prod                  # never two prod deploys at once
      cancel-in-progress: false
    environment: prod                     # optional: GitHub environment with required reviewers
    env:
      DATABRICKS_HOST: ${{ secrets.DATABRICKS_HOST }}
      DATABRICKS_TOKEN: ${{ secrets.DATABRICKS_TOKEN }}
    steps:
      - uses: actions/checkout@v4
      - uses: databricks/setup-cli@main
      - run: databricks bundle validate -t prod
      - run: databricks bundle deploy -t prod --auto-approve
```

Why each piece is there:
- **`paths:`** filters skip CI when you only edit another project's folder. Watch out: if you make `test` and `validate` **required** checks in branch protection, a PR that doesn't touch these paths never runs them, so they stay "pending" forever. Either drop `paths:` from `pull_request`, or don't make path-filtered workflows required.
- **`validate` on PRs** catches broken YAML and references **before** merge, not after.
- **`concurrency: deploy-prod`** allows one deploy at a time. If more merges arrive while one is deploying, GitHub keeps the newest as pending and cancels older pending ones, so deploys never overlap and the latest code wins.
- **`--auto-approve`**: some changes (like deleting or recreating a resource) normally ask for confirmation. CI has no human to answer, so you approve in advance, which is exactly why **review happens on the PR**.
- **`environment: prod`** lets you add GitHub's "required reviewers" for prod deploys. It's optional, but common in regulated teams.
- **Pinning** actions and CLI versions makes builds reproducible. `@main` can change under you.

## Make it a real gate

- In GitHub, open **Settings → Branches → Branch protection rules** for `main`:
  - require pull requests
  - require the `test` and `validate` status checks to pass
  - block direct pushes
- Add a status badge to the README:
  `![ci](https://github.com/<you>/databricks-portfolio/actions/workflows/ci.yml/badge.svg)`

## Try the whole loop

1. On a branch, make a tiny change, e.g. add a column comment in `03_gold.sql`. Open a PR and watch `test` and `validate` run.
2. Break a test on purpose and push. The PR shows a red check and can't be merged. Fix it.
3. Merge. Watch `deploy` run and confirm the change in prod (the comment appears in Catalog Explorer).

## Going further (what mature teams add)

- **Integration test on PRs:** deploy to `dev` and `databricks bundle run -t dev orders_daily` with a small `batches`, so the quality gate runs on the PR's code.
- **Staging:** a `staging` target deployed on merge, with prod deployed on a tag or release (`on: release`).
- **Rollback:** because prod = `main`, rolling back is `git revert` + merge, and CI redeploys the previous version. Data changes may also need a Delta `RESTORE`.
- **Linting:** `ruff` for Python, `sqlfluff` for SQL, run in the `test` job.

> **On the job:** Many teams' first bad day is a deploy that "worked on my machine". When someone asks "how do you deploy?", the answer they want is: "Every change goes through a PR with tests and bundle validation; merges to main deploy through CI using a service principal; nobody deploys prod by hand."

> **Common mistake:** Putting the workflow file inside the project folder (`02-lakehouse-pipeline/.github/workflows/`). GitHub ignores it. Workflows must live in `.github/workflows/` at the repository root. Use `working-directory` to point at the project.

```quiz
Q: Why run `databricks bundle validate` on pull requests, not only before deploy?
- [x] To catch configuration errors before the change is merged into main
- [ ] Because deploy can't validate
- [ ] To speed up unit tests
> Failing on the PR keeps main always deployable.

Q: What does `concurrency: deploy-prod` prevent?
- [ ] Tests running in parallel
- [x] Two prod deployments running at the same time and interleaving changes
- [ ] Pull requests from forks
> Serializing deploys avoids racing, half-applied states.

Q: Which CI authentication method avoids storing any long-lived secret?
- [ ] A personal access token
- [ ] A service principal client secret
- [x] A service principal with GitHub OIDC (workload identity federation)
> GitHub issues a short-lived token per run; Databricks trusts it via a federation policy.

Q: A token was accidentally committed to a public repo. What's the first thing to do?
- [x] Revoke the token immediately in Databricks
- [ ] Delete the commit
- [ ] Make the repo private
> Assume it was copied the moment it was pushed. Revoke first, then clean up history and rotate.
```

## Checklist
- [ ] Create a short-lived token and add `DATABRICKS_HOST` / `DATABRICKS_TOKEN` as GitHub secrets
- [ ] Add `.github/workflows/ci.yml` at the repo root with test, validate and deploy jobs
- [ ] Protect `main`: require PRs and the `test` and `validate` checks
- [ ] Open a PR with a failing test and confirm it's blocked, then fix it
- [ ] Merge to `main` and watch the bundle deploy to `prod`
- [ ] Add a CI status badge to the README
- [ ] Note in the README how a service principal with OIDC would replace the personal token
