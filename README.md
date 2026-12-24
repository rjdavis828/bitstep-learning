# Bitstep Learning

A desktop app for learning by doing. Lessons sit on the left and the **real, signed-in tool** on the right, and progress is tracked as you tick off each lesson's checklist. The first course is the 16-week Databricks job-readiness plan, with your Databricks workspace in the right pane.

## Install (no coding needed)

The same links always get the newest version.

**Mac** (Apple chip or Intel): download **[Bitstep-Learning.dmg](https://github.com/rjdavis828/bitstep-learning/releases/latest/download/Bitstep-Learning.dmg)**

1. Open the DMG and drag **Bitstep Learning** into **Applications**.
2. Open it from Applications. The first time, macOS says it can't check the app. Click **Done** (or **OK**).
3. Open **System Settings → Privacy & Security**, scroll down and click **Open Anyway** next to Bitstep Learning. Click **Open Anyway** again and enter your Mac password.

If macOS ever says the app "is damaged", run this once in Terminal, then open it again:

```bash
xattr -dr com.apple.quarantine "/Applications/Bitstep Learning.app"
```

**Windows** (64-bit): download **[Bitstep-Learning-Setup.exe](https://github.com/rjdavis828/bitstep-learning/releases/latest/download/Bitstep-Learning-Setup.exe)**

1. Run it. If Windows shows **Windows protected your PC**, click **More info**, then **Run anyway**.
2. It installs for your user account (no admin password needed), adds a Start menu shortcut and opens Bitstep Learning.

You only do the security step once, because the app isn't signed with a paid Apple or Microsoft certificate. After that, an **Update** button appears in the app when there's a new version: click it and the app updates and restarts.

All versions are listed on the [releases page](https://github.com/rjdavis828/bitstep-learning/releases).

## Run from source

```bash
npm install     # first time only
npm start
```

## Release a new version

Merging a pull request into `main` releases a new version. The PR's label picks the version bump:

| Label | Use it for | Example |
|---|---|---|
| `major` | Breaking changes | 2.1.0 → 3.0.0 |
| `minor` | New lessons or features | 2.1.0 → 2.2.0 |
| `patch` | Fixes. Also used when the PR has no label | 2.1.0 → 2.1.1 |
| `no-release` | Merge without shipping (docs, tidy-ups) | no release |

On merge, the **Auto release** workflow (`.github/workflows/auto-release.yml`) bumps `package.json`, commits and tags on `main`, then starts the Release workflow on the new tag, which builds the universal Mac app and the Windows installer and publishes the GitHub release. The PR title becomes the note shown in the app's update prompt. Follow it in the repo's **Actions** tab.

Every pull request also builds both apps without publishing, so a broken build shows up before it's merged.

You can still release by hand: `npm version minor` then `git push --follow-tags`. The tag must match the version in `package.json`.

### How updates reach people

Installed apps check `https://github.com/rjdavis828/bitstep-learning/releases/latest/download/latest.json` a few seconds after they start and every two hours after that. When there's a newer version an **Update to vX.Y.Z** button appears in the top bar. Click it, confirm, and the app installs the update and restarts. You can also check by hand from **Check for Updates…** in the app menu (Mac) or the Help menu (Windows), or **Settings → App updates**.

- **Mac:** the app downloads the zip, checks its SHA-256, bundle id, version and code signature, and swaps the new app in once it quits.
- **Windows:** the app downloads the installer, checks its SHA-256 and runs it silently once it quits. The installer reopens the app.

A log is kept in `update.log` next to your progress.

Your progress, notes and Databricks sign-in live outside the app, so updates never touch them: `~/Library/Application Support/bitstep-learning` on a Mac, `%APPDATA%\bitstep-learning` on Windows. The app used to be called Databricks Learning Studio: on first start it copies progress from the old `databricks-learning-studio` folder. You may need to sign in to Databricks once more.

### Test a Mac build locally

| Command | What it does |
|---|---|
| `npm run build` | Build a universal Mac app into `dist/` with a local update feed in `releases/` |
| `npm run release` | Same, but bump the patch version first (`-- --minor` / `-- --major`, `-- --notes "what changed"`) |
| `npm run install-app` | Install the latest local build to /Applications (or `-- ~/Applications`) |
| `node scripts/ci-build.js --mac` / `--win` | The build GitHub runs, pointed at the GitHub releases |
| `npm start` | Run from source, without installing |

An app installed from a local build updates from `releases/` only. Install from the GitHub release to get GitHub updates.

## What's in it

- **61 lessons**, organized as follows:
  - Week 0 setup
  - Phase 1 Foundations, Phase 2 Data engineering (one flagship pipeline), Phase 3 Production skills
  - Phase 4 for three tracks (Data Engineer, Analyst, ML/AI)
  - Phase 5 On the job (tickets, debugging, observability, a capstone sprint)
  - Phase 6 Certify and launch
  - Interview prep: 30 concept questions, a 40-problem drill bank, system design, behavioural

  Lessons include ~40 animated diagrams, 20 interactive widgets and ~200 quiz questions. The lessons include 3 portfolio projects. Everything runs on Databricks Free Edition (serverless + Unity Catalog).
- **Embedded Databricks.** Sign in once (email one-time code, Google or Microsoft) and the app keeps you signed in. It detects your workspace URL automatically.
- **Code blocks** have **Copy** and **Paste into Databricks**, which pastes into the notebook cell or SQL editor you last clicked in the right pane.
- **Workspace links** in lessons (e.g. "Open the SQL editor ↗") open that page in the right pane.
- **Progress tracking:**
  - overall and per-phase %
  - lessons and tasks done
  - pace vs. your start date
  - a streak and a 12-week activity heatmap
  - per-lesson notes
  - export and import
- **Layout:** Material / Split / Databricks modes, a drag-to-resize divider (double-click resets), swap sides, collapsible outline (Ctrl/Cmd+B), light/dark theme. Alt+←/→ moves between lessons.

## Why a desktop app and not a web page with an iframe

Databricks sends `X-Frame-Options` / CSP `frame-ancestors` headers, so browsers refuse to show its login in an `<iframe>`. The app uses Electron's `<webview>`, an embedded browser frame that isn't subject to those headers and keeps first-party cookies, so login works and persists. If you open `app/index.html` in a normal browser it still works for reading lessons, but the Databricks pane shows a notice instead of a login.

If Google sign-in complains about the browser, use **email sign-in**.

## Where things live

| Path | What |
|---|---|
| `content/phases.json` | Phase order and the lesson files in each phase |
| `content/<phase>/*.md` | Lessons: front matter (`id`, `title`, `week`, `minutes`, `type`, `track`, `workspace`) + Markdown + a `## Checklist` |
| `app/` | UI (`index.html`, `app.js`, `content.js`, `styles.css`) |
| `main.js`, `preload.js` | Electron main process: window, embedded Databricks session, progress file, link handling |
| `updater.js` | Checks the update feed and installs new versions |
| `scripts/` | `ci-build.js` and `ci-feed.js` (GitHub release builds and feed), `release.js` (local Mac build), `install.js` (install a local build), `make-icon.js` (renders `build/icon.png`) |
| `.github/workflows/release.yml` | Builds and publishes Mac and Windows releases on a version tag |
| `dist/`, `releases/` | Build output and the local update feed (generated) |

**Editing lessons:** change the Markdown and restart (or reload with Cmd+R). Progress is keyed on lesson `id` and the checklist item text, so renaming a checklist item resets just that item. Pin it with `{#some-id}` at the end of the line to avoid that. Link syntax:
- `[text](ws:/sql/editor)` opens a workspace path in the right pane
- `[text](pane:https://…)` opens any URL in the right pane
- normal `https://` links open in your browser

**Rich blocks in lessons:**

````markdown
```mermaid
flowchart LR
  A["Landing"] --> B["Bronze"]
```

```viz
delta-log
```

```quiz
Q: Which is an action?
- [ ] filter
- [x] count
> count triggers a job. (Mark several [x] for a multi-select question.)
```

> **On the job:** a callout. Also: Tip, Note, Warning, Watch out, Common mistake,
> In the real world, Interview, Free Edition, Why it matters, Try it.
````

**Hints:** put `<details><summary>Hint</summary>` directly before a `<details><summary>Solution</summary>` and the solution stays locked until the hint is opened. Opened hints are saved in the progress file.

Widgets live in `app/viz/*.js` and register with `Viz.register('name', (host) => …)`. Quiz answers are saved in the progress file and counted on the Overview. Animations can be turned off in Settings (and respect the OS "reduce motion" setting).

**Progress** is saved to `progress.json` in `~/Library/Application Support/bitstep-learning` (Mac) or `%APPDATA%\bitstep-learning` (Windows). The exact path is shown in Settings, which also has export, import and reset.

## Checking it works

```bash
npm run smoke
```

This loads the app off-screen with a throwaway profile, renders every lesson, mounts every diagram and widget, waits for the Databricks pane, prints a JSON report and writes screenshots. Set `SMOKE_OUT=<dir>` to choose where.
