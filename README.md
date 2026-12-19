# Databricks Learning Studio

A desktop app for the 16-week Databricks job-readiness plan. Training material sits on the left and your **real, signed-in Databricks workspace** on the right. Progress is tracked as you tick off each lesson's checklist.

## Install (no coding needed)

Works on any Mac, Apple chip or Intel.

1. Download **[Databricks-Learning-Studio.dmg](https://github.com/rjdavis828/datawarehouse-learning/releases/latest/download/Databricks-Learning-Studio.dmg)** and open it.
2. Drag **Databricks Learning Studio** into **Applications**.
3. Open it from Applications. The first time, macOS says it can't check the app. Click **Done** (or **OK**).
4. Open **System Settings → Privacy & Security**, scroll down and click **Open Anyway** next to Databricks Learning Studio. Click **Open Anyway** again and enter your Mac password.

You only do step 4 once, because the app isn't signed with a paid Apple Developer ID. After that, an **Update** button appears in the app when there's a new version: click it and the app updates and restarts.

If macOS ever says the app "is damaged", run this once in Terminal, then open it again:

```bash
xattr -dr com.apple.quarantine "/Applications/Databricks Learning Studio.app"
```

## Run from source

```bash
npm install     # first time only
npm start
```

## Build and publish a version

```bash
npm run release          # build a new version (bumps 2.0.1 → 2.0.2), universal for Apple chip + Intel
npm run install-app      # first time only: put it in this Mac's /Applications
npm run publish-release  # upload it to GitHub so others can download and update to it
```

`publish-release` needs the GitHub CLI, signed in once: `brew install gh && gh auth login`. It asks before anything goes public, then creates release `vX.Y.Z` in the public repo [rjdavis828/datawarehouse-learning](https://github.com/rjdavis828/datawarehouse-learning) (set in `package.json` under `studio.releasesRepo`). This source repo stays private: only the built app goes there.

### Updating

When lessons or app code change, run `npm run release` and then `npm run publish-release`. Installed apps check for a new version a few seconds after they start and every two hours after that. When one is ready an **Update to vX.Y.Z** button appears in the top bar. Click it, confirm, and the app installs the update and restarts. You can also check by hand from **Databricks Learning Studio → Check for Updates…** in the menu bar, or **Settings → App updates**.

Your progress, notes and Databricks sign-in live in `~/Library/Application Support/databricks-learning-studio`, outside the app, so updates never touch them.

| Command | What it does |
|---|---|
| `npm run release` | Bump the patch version and build. Add `-- --minor` / `-- --major` / `-- --no-bump`, `-- --notes "what changed"` to show in the update prompt, or `-- --local` for a build that only updates from this folder's `releases/` |
| `npm run build` | Same build without changing the version |
| `npm run publish-release` | Upload the latest build to the public releases repo (asks first; `-- --yes` skips the question) |
| `npm run install-app` | Install the latest release to /Applications (or `-- ~/Applications`) |
| `npm start` | Run from source, without installing |

How it works: `scripts/release.js` builds a universal, ad-hoc signed `.app`, `.zip` and `.dmg` with electron-builder into `dist/`. It copies the zip to `releases/` with a `latest.json` feed (version, file, SHA-256, notes). `scripts/publish.js` uploads the zip, `latest.json` and the DMG (as `Databricks-Learning-Studio.dmg`, so the download link never changes) to a GitHub release. `updater.js` in the app reads `https://github.com/<releases repo>/releases/latest/download/latest.json`. It verifies the zip's checksum, bundle id, version and code signature, then swaps the new bundle in once the app quits and relaunches it. A log is kept in `update.log` next to your progress. Because the app is ad-hoc signed rather than signed with an Apple Developer ID, each Mac clicks **Open Anyway** once on first open; updates after that need no extra step.

To send updates somewhere else, build with `STUDIO_UPDATE_FEED=https://…/latest.json npm run release` and upload `latest.json` plus the zip to that location.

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
| `scripts/` | `release.js` (build), `publish.js` (upload to the public releases repo), `install.js` (first install), `make-icon.js` (renders `build/icon.png`) |
| `dist/`, `releases/` | Build output and the local copy of the update feed (generated) |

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

Widgets live in `app/viz/*.js` and register with `Viz.register('name', (host) => …)`. Quiz answers are saved in the progress file and counted on the Overview. Animations can be turned off in Settings (and respect the OS "reduce motion" setting).

**Progress** is saved to `~/Library/Application Support/databricks-learning-studio/progress.json`. The exact path is shown in Settings, which also has export, import and reset.

## Checking it works

```bash
npm run smoke
```

This loads the app off-screen with a throwaway profile, renders every lesson, mounts every diagram and widget, waits for the Databricks pane, prints a JSON report and writes screenshots. Set `SMOKE_OUT=<dir>` to choose where.
