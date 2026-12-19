---
id: w0-tools
title: GitHub, VS Code and the Databricks CLI
week: 0
minutes: 90
type: setup
workspace: Workspace=/browse
---
Your workspace is where code **runs**. GitHub is where your work **lives**, and it's what a recruiter or hiring manager actually opens. This lesson sets up the tools that connect the two, so every project lands in your portfolio from day one instead of being copied over in a rush at the end.

## What each tool does

| Tool | What it is | Why you need it here |
|---|---|---|
| **Git** | Version control on your computer: a history of every change, in commits. | Every project is a Git repo. Clean commit history is something interviewers look at. |
| **GitHub** | A website that hosts Git repos. | Your public portfolio. In Phase 3, GitHub Actions runs your tests and deploys your pipeline. |
| **GitHub CLI** (`gh`) | GitHub from the terminal. Optional. | Creates repos in one command and signs Git in, so `git push` never asks for a password. |
| **Databricks CLI** (`databricks`) | Your workspace from the terminal. | You sign in once and it remembers you. VS Code, Asset Bundles (Phase 3) and CI all use it. |
| **VS Code + Databricks extension** | A code editor, plus a plugin that connects it to your workspace. | Real editor features (search, refactor, tests, Git) for the `.py` and `.sql` files of your flagship project. |
| **Git folders** in Databricks | A Git repo cloned *inside* your workspace. | Notebooks you write in the browser get committed and pushed like any other code. |

Here's how they fit together:

```mermaid
flowchart LR
  subgraph laptop["Your computer"]
    vsc["VS Code<br/>+ Databricks extension"]
    clone["databricks-portfolio<br/>(local clone)"]
    cli["Databricks CLI<br/>~/.databrickscfg"]
  end
  gh["GitHub<br/>databricks-portfolio (public)"]
  subgraph ws["Databricks workspace"]
    gf["Git folder<br/>/Users/you/databricks-portfolio"]
    run["Serverless compute,<br/>jobs, pipelines"]
  end
  vsc --- clone
  clone -- "git push / pull" --> gh
  gh -- "Pull in the Git dialog" --> gf
  gf -- "Commit & push" --> gh
  vsc -- "uses the CLI's sign-in" --> cli
  cli -- "bundle deploy (Phase 3)" --> run
  gf --> run
```

There are two ways code gets into Databricks, and you'll use both:

- **Notebook work** (Phases 1–2): write in the browser, inside a Git folder. Commit and push from the workspace.
- **Production work** (Phase 3 on): write `.py` files and tests in VS Code, push to GitHub, and deploy with `databricks bundle deploy`.

> **Common mistake:** editing the same file in the browser *and* on your computer without pulling first. Git will then ask you to merge two versions. Rule of thumb: **pull before you start, push when you stop**, wherever you're working.

## Check your setup

This panel looks at your computer, your GitHub account and your workspace. Run it now to see what's already done, then again after each step below. Each row tells you what to do if it fails. When a group passes, the matching checklist item at the bottom gets ticked for you.

```setup-checks
```

## 1. Git and a GitHub account

**Install Git.** On a Mac, Git comes with Apple's Command Line Tools. If `git --version` asks you to install them, say yes, or run:

```bash
xcode-select --install
```

**Tell Git who you are.** Every commit records an author. Use the email that's on your GitHub account, or GitHub won't link the commits to your profile and your contribution graph stays empty:

```bash
git config --global user.name "Your Name"
git config --global user.email "you@example.com"
git config --global init.defaultBranch main
```

> **Tip:** if you'd rather not publish your email, use the private `…@users.noreply.github.com` address from GitHub → Settings → Emails. It still counts toward your profile.

**Make a GitHub account** at [github.com](https://github.com) if you don't have one. Pick a professional username, because it ends up on your CV. Add a photo, your name and a one-line bio. Recruiters do look.

**Install the GitHub CLI and sign in** (optional, but recommended):

```bash
brew install gh
gh auth login
```

Choose *GitHub.com → HTTPS → Yes (authenticate Git) → Login with a web browser*. After that, `git push` uses your GitHub sign-in and never asks for a password.

## 2. One portfolio repo

All your projects go in a single public repo called `databricks-portfolio`, one folder per project:

```text
databricks-portfolio/
├── README.md              # portfolio overview + links
├── 01-exploratory-analysis/
├── 02-lakehouse-pipeline/ # flagship: bundle, src/, tests/, .github/workflows
└── 03-specialization/
```

One repo with a strong README is easier for a reviewer to take in than five scattered ones, and it gives you one link to put on your CV.

Create it, clone it and add the folders. Git only tracks **files**, not empty folders, so each folder gets a placeholder README:

```bash
mkdir -p ~/projects && cd ~/projects
gh repo create databricks-portfolio --public --add-readme --clone
cd databricks-portfolio
for d in 01-exploratory-analysis 02-lakehouse-pipeline 03-specialization; do
  mkdir -p "$d" && printf '# %s\n\nComing soon.\n' "$d" > "$d/README.md"
done
printf '.databricks/\n.venv/\n__pycache__/\n.DS_Store\n*.pyc\n.env\n' > .gitignore
git add . && git commit -m "Scaffold portfolio layout" && git push
```

No GitHub CLI? Create the repo at [github.com/new](https://github.com/new) (public, with a README), then `git clone https://github.com/<you>/databricks-portfolio.git` and run the rest from `cd databricks-portfolio`.

> **Watch out:** the `.gitignore` keeps local clutter and secrets out of the repo. `.databricks/` is the folder bundles write locally. Your Databricks sign-in lives in your home folder (`~/.databrickscfg`), never in the repo. Never commit tokens, passwords or `.env` files: GitHub's secret scanning will flag them, and so will interviewers.

## 3. Databricks CLI

The CLI is one program (`databricks`) that can do almost anything the workspace UI can: list files, run jobs, manage catalogs, deploy bundles. On a Mac:

```bash
brew tap databricks/tap
brew install databricks
databricks --version
```

The version should be **0.205 or higher** (currently 0.2xx). If you see `0.18.x`, you have the old Python package `databricks-cli`. It can't do browser sign-in or bundles. Remove it with `pip uninstall databricks-cli` and use the Homebrew one.

**Sign in.** Use your workspace URL. The app saved it, and you can see it in Settings: it looks like `https://dbc-1a2b3c4d-5e6f.cloud.databricks.com`.

```bash
databricks auth login --host https://<your-workspace>.cloud.databricks.com
```

It's a short conversation, step by step:

**1. The CLI asks for a profile name, and waits.** You'll see the prompt with a blinking cursor:

```text
✔ Databricks profile name [dbc-1a2b3c4d-5e6f]: █
```

Nothing is broken: it's waiting for you to type. A **profile** is a nickname for one workspace sign-in, and the name in brackets is the suggested one. Type `DEFAULT` and press **Enter**:

```text
✔ Databricks profile name [dbc-1a2b3c4d-5e6f]: DEFAULT
```

The name `DEFAULT` is special: commands use it when you don't say `--profile`. If you just press Enter, the profile gets the bracketed name instead, and you'll have to add `--profile dbc-1a2b3c4d-5e6f` to every command.

**2. Your web browser opens on a Databricks sign-in page.** This is your normal browser (Safari, Chrome…), not this app, so you're probably **not** signed in there yet. Sign in the same way you did here: **Continue with email**, then the one-time code. If Databricks asks whether to allow the **Databricks CLI** to access your account, allow it.

**3. The browser says you can close the tab, and the terminal confirms the profile was saved.** You get your prompt back. If the browser didn't open by itself, the terminal prints a long URL: copy it into your browser.

Behind the scenes, the CLI wrote the profile (your host + `auth_type = databricks-cli`) to `~/.databrickscfg` and cached a sign-in token under `~/.databricks/` that refreshes on its own. There's no personal access token to create, copy or leak.

> **Watch out:** if you run `auth login` again later and type `DEFAULT` again, it replaces your `DEFAULT` profile. That's what you want when the sign-in expired. If you ever have two workspaces, give the second one its own name (say `work`) and use `--profile work`.

**Check it worked:**

```bash
databricks current-user me        # who you're signed in as
databricks auth profiles          # every profile, and whether it's valid
databricks catalogs list          # a real call to your workspace
```

You'll use the CLI properly in Phase 3 (Asset Bundles and CI). For now it only needs to work.

## 4. VS Code + Databricks extension

```bash
brew install --cask visual-studio-code
```

Open VS Code once, then press **⌘⇧P** and run **Shell Command: Install 'code' command in PATH**. That lets you open any folder from the terminal with `code .`.

Install the **Databricks** extension (publisher: Databricks) from the Extensions view, or run:

```bash
code --install-extension databricks.databricks
```

Then open your repo:

```bash
code ~/projects/databricks-portfolio
```

Click the **Databricks** icon in the left bar. The extension signs in with the **same profiles the CLI created**, so you pick your workspace from a list instead of signing in again. It works around an **Asset Bundle** (a `databricks.yml` file in the project), which you'll create for `02-lakehouse-pipeline` in Phase 3. Then it lets you sync files to the workspace, run a `.py` file or notebook on serverless compute, and deploy and run jobs, all without leaving the editor. For this week, it's enough that it's installed and can see your profile.

> **Tip:** also install Microsoft's **Python** extension. You'll want linting and pytest support in Phase 3.

## 5. Git folders inside Databricks

So notebooks you write in the workspace are versioned:

1. In Databricks, open your user **Settings → Linked accounts**, choose **GitHub**, and click **Link Git account**. Approve the Databricks GitHub app. Giving it access to just `databricks-portfolio` is fine.
2. Go to [Workspace](ws:/browse), open your home folder, then choose **Create → Git folder**, and paste your repo URL (`https://github.com/<you>/databricks-portfolio`).
3. Work inside that Git folder. The branch name button at the top of a notebook opens the Git dialog: **Pull** before you start, then **Commit & Push** when you stop.

> **Common mistake:** choosing **Create → Folder** and naming it `databricks-portfolio`. It looks the same in the sidebar but isn't connected to GitHub: there's no branch button and nothing to commit. A real Git folder shows a branch icon next to its name. If you made a plain folder, rename it so the name is free, then create the Git folder.

Notebooks are saved in Git as source files (`.py` or `.sql` with special comments). That's why they show up readably on GitHub and in pull requests.

> **Why both?** Git folders are convenient for notebooks. The CLI and VS Code are how production code and bundles get deployed. Interviewers like seeing both.

> **On the job:** most teams don't let anyone edit production notebooks by hand. Code goes through a pull request, CI runs the tests, and a bundle deploys it. Setting this up now means your portfolio already looks like that.

## If something doesn't work

| Symptom | Likely cause | Fix |
|---|---|---|
| `git push` asks for a password | Git isn't signed in to GitHub. | `gh auth login`, answer *Yes* to authenticating Git. GitHub no longer accepts account passwords for Git. |
| `command not found: databricks` | Not installed, or the terminal was open before you installed it. | Open a new terminal tab. Check `which databricks`. |
| `auth login` seems stuck at `Databricks profile name […]:` | It's waiting for you to type a profile name. | Type `DEFAULT` and press Enter. |
| `auth login` opened the browser, but it shows a sign-in page | Your browser isn't signed in to Databricks; only this app is. | Sign in there with **Continue with email**. |
| `databricks --version` says 0.18 | The old pip package is first on your PATH. | `pip uninstall databricks-cli`, then open a new terminal. |
| `current-user me` says the token is invalid | The cached sign-in expired or was for another workspace. | `databricks auth login --host <your workspace URL>` again. |
| Commits on GitHub don't show your avatar | `user.email` doesn't match an email on your GitHub account. | Set it to your GitHub email or noreply address. Fixes future commits. |
| Creating a Git folder says you don't have access | GitHub isn't linked, or the GitHub app can't see that repo. | Redo step 5.1 and grant access to `databricks-portfolio`. |

## Checklist
- [ ] Install Git and set your commit name and email
- [ ] Create a public GitHub repo named `databricks-portfolio` with the folder layout above
- [ ] Clone the portfolio repo to your computer and push the folder layout
- [ ] Install the Databricks CLI and run `databricks auth login` against your workspace
- [ ] Install VS Code and the Databricks extension
- [ ] Connect GitHub in Databricks and clone the repo as a Git folder
