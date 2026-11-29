# FlagLens: self-hosted Flagsmith, inside your editor

[![CI](https://github.com/DaZeDLooN/toggle-wars/actions/workflows/ci.yml/badge.svg)](https://github.com/DaZeDLooN/toggle-wars/actions/workflows/ci.yml) [![Release](https://img.shields.io/github/v/release/DaZeDLooN/toggle-wars)](https://github.com/DaZeDLooN/toggle-wars/releases/latest) [![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

**FlagLens is a VS Code extension and CLI that connects your code to your own Flagsmith instance.** It shows every flag's live state above the line that checks it, catches flag keys that do not exist before they ship, and turns a Feature Health alert from production into a red line on the exact `if` statement. From there, one confirmed click turns the flag off for everyone, segment and identity overrides included, and a second click copies an incident summary for your team.

Built for Toggle Wars, Track 3: Build on Open Source Flagsmith. Everything here runs against a self-hosted, open-source Flagsmith started with one Docker Compose command.

**Jump to:** [Quick start](#quick-start-about-5-minutes) · [Try the demo](#try-the-demo) · [How Flagsmith is used](#how-flagsmith-is-used) · [CLI and CI](#cli-and-ci) · [Troubleshooting](#troubleshooting)

![FlagLens showing flag state above each flag check, a stale flag and a missing flag](docs/images/overview.png)

## The problem

Feature flags live in a dashboard; the code that reads them lives in an editor. That gap causes real bugs:

- **Typos fail silently.** `isFeatureEnabled('new_chekout')` compiles, runs and quietly returns `false` forever, because Flagsmith SDKs fall back to a default for unknown keys. The demo app contains exactly this bug: a discount that never applies.
- **"Is this on in production?"** means a context switch to the dashboard, every time.
- **Incidents are far from code.** When monitoring flags a feature as unhealthy, someone has to find which flag, which file and which line, then find the dashboard and the switch.
- **Flag debt is invisible.** Stale flags stay in code for months; flags nobody reads pile up in Flagsmith.
- **Self-hosters get less tooling.** Flagsmith's GitHub integration is SaaS-only, its Code References scanner runs only as a GitHub Action, and there is no Flagsmith editor extension at all.

Hosted flag services already ship editor extensions ([LaunchDarkly](https://github.com/launchdarkly/ld-vscode), [PostHog](https://posthog.com/docs/vscode-extension/flag-management), [DevCycle](https://devcycle.com/blog/bring-feature-flags-to-your-ide-with-the-new-vs-code-extension), [ConfigCat](https://github.com/configcat/vscode-extension-configcat)). FlagLens brings that workflow to self-hosted, open-source Flagsmith and builds on what is specific to Flagsmith: Feature Health alerts shown on the exact line with a confirmed rollback, its `STALE` and `UNHEALTHY` tags, and Code References published from any CI.

## What FlagLens does

### Alert-to-line kill switch
When a Feature Health provider reports a flag unhealthy, FlagLens notifies you, opens the exact check and turns the status bar red. It also says when the flag last changed relative to the alert ("changed 4 minutes before the alert"), the first question in any flag incident.

The kill switch checks who still gets the flag, not just the environment default. Flagsmith evaluates identity overrides first, then segment overrides, then the default, so turning off only the default can leave a segment on the broken path. FlagLens lists the overrides that are on and turns off all of them in one confirmed step, on normal and versioned environments. No dashboard hunt, no deploy.

![Kill switch: still on for segment internal_staff although the default is off](docs/images/kill-switch.png)

**Copy incident summary** puts a Markdown brief on the clipboard for Slack or an issue: the alert and its links, who still gets the flag, when it last changed, and permalinks to every line that reads it.

![Feature Health notification with Show in code, Turn off in Production and Copy summary](docs/images/incident-notification.png)

### Alert rules for any flag, in one click
Feature Health only helps if your monitoring knows which flag an alert is about. **Create a Prometheus alert rule** (in the flag's hover, its right-click menu in the sidebar, or the Command Palette) sets up the project's Alertmanager-compatible Feature Health provider if it is missing, then copies a ready rule and receiver: the `flagsmith_feature` and `flagsmith_environment` labels Flagsmith matches on, the exact environment name, the webhook URL and `send_resolved: true`, so the flag goes healthy again when the alert clears. You only write the query.

### Flag state where you read it
A code lens above every flag check shows its state in the current environment with a one-click toggle and a ✓/✗ summary across all environments. Hover for every environment's state and value, tags, references and a dashboard link.

![Hover table showing new_checkout across environments](docs/images/hover.png)

### Missing flags caught before they ship
Keys that do not exist in Flagsmith are underlined with a "did you mean" quick fix, or created in Flagsmith from the editor. Stale flags are faded with a hint to remove them.

### Production guard
Any toggle in an environment named like "prod" needs confirmation, and the status bar turns amber while you are looking at production.

![Production confirmation dialog and amber status bar](docs/images/production-guard.png)

### Code audit view
Unhealthy flags, keys missing in Flagsmith, stale flags still in code, and flags nothing reads.

![Code audit view with unhealthy, missing and stale groups](docs/images/audit-view.png)

### Code References from any repository
Publish where each flag is used to Flagsmith's Code References from a local checkout, GitLab, Bitbucket or any CI, not just GitHub Actions. Only paths and line numbers leave your machine.

![Publish code references confirmation](docs/images/publish-refs.png)

### How Flagsmith is used

| FlagLens feature | Flagsmith capability |
|---|---|
| Flag state, hover, toggles, audit | Admin API: projects, environments, features, feature states, tags |
| Toggles in versioned environments | Feature versioning (v2 versions API) |
| Missing-flag quick fix | Admin API: create feature |
| Stale and unhealthy markers | `STALE` and `UNHEALTHY` system tags |
| Kill switch and incident alerts | Feature Health events and the webhook provider |
| Kill switch that covers every override | Segment overrides (feature segments) and identity overrides, through both the classic and the v2 versioning APIs |
| Override counts in hovers and the sidebar | Per-environment feature listing (`num_segment_overrides`, `num_identity_overrides`) |
| "Changed 4 minutes before the alert" | Feature state `updated_at` compared with the Feature Health event time |
| Alert rule for a flag | Feature Health providers API (the Grafana provider accepts Alertmanager webhooks) |
| Publishing references | Code References API |
| One-command local instance and demo | Open-source Flagsmith Docker image; `setup.mjs` uses the sign-up, organisation, project, environment and API key endpoints |

The same checks run in CI through the CLI, so a pull request that reads a flag missing from Flagsmith fails before it merges.

## Quick start (about 5 minutes)

You need Docker, Node.js 18 or later and VS Code 1.90 or later. Commands are the same on macOS, Linux and Windows unless marked.

**1. Start open-source Flagsmith** (pinned to 2.295.2) on http://localhost:8000. The first start downloads the images, so give it a few minutes.

```bash
cd self-hosted
docker compose -p flaglens up -d
```

**2. Create the demo account, project and flags** with one command:

```bash
cd ../demo-app
node setup.mjs
```

It waits for Flagsmith, signs up the admin account `admin@example.com` with a random password, creates the `Toggle Wars Demo` project with Development and Production, creates an organisation API key and loads the demo flags. At the end it prints the dashboard login and the key. Keep both private.

<details>
<summary>Prefer to click through the dashboard, or already have an account?</summary>

To reuse an existing account, set `FLAGSMITH_ADMIN_EMAIL` and `FLAGSMITH_ADMIN_PASSWORD` before `node setup.mjs`.

To do it by hand: open http://localhost:8000 and sign up (the first user becomes the admin), create a project named `Toggle Wars Demo`, then open Organisation settings, API Keys, and create a key. Then load the demo flags:

```bash
# macOS and Linux
export FLAGSMITH_API_KEY=<your key>
node seed.mjs "Toggle Wars Demo"
```

```powershell
# Windows PowerShell
$env:FLAGSMITH_API_KEY="<your key>"
node seed.mjs "Toggle Wars Demo"
```

</details>

**3. Install FlagLens.** Download `flaglens-v0.5.0.vsix` from the [latest release](https://github.com/DaZeDLooN/toggle-wars/releases/latest), then:

```bash
code --install-extension flaglens-v0.5.0.vsix
```

Or in VS Code: Extensions view, `...` menu, Install from VSIX. To build it yourself instead, see [Development](#development).

**4. Connect.** Open the `demo-app` folder in VS Code, run **FlagLens: Connect to Flagsmith** from the Command Palette, keep `http://localhost:8000` and paste the key that setup printed. The key goes into VS Code's secret storage (your OS keychain), never into settings or files.

You should now see flag states above the checks in `demo-app/src/checkout.ts`. Carry on with the demo below.

### Try the demo

The incident steps run scripts that need the key in your terminal; `setup.mjs` prints the line to paste (`export FLAGSMITH_API_KEY=...`, or `$env:FLAGSMITH_API_KEY="..."` in PowerShell).

| Do this | You should see |
|---|---|
| Open `demo-app/src/checkout.ts` | Flag state above each check; `legacy_cart` marked stale; `new_chekout` underlined as missing |
| Put the cursor on `new_chekout`, open the lightbulb | "Change to new_checkout" and "Create in Flagsmith" |
| Click "toggle" on `new_checkout` | It flips in Flagsmith within a second; the dashboard agrees |
| Click the status bar, choose Production, toggle | Amber status bar and a confirmation dialog |
| Run `node simulate-incident.mjs unhealthy` in `demo-app` | Within 15 seconds: notification, red status bar, red line and a 🔥 "turn off in Production" lens. `new_checkout` is off by default in Production but on for the `internal_staff` segment, and FlagLens counts that as live |
| Click the 🔥 lens | The dialog quotes the alert, says when the flag last changed, and shows "Still on for segment internal_staff" |
| Confirm "Turn off for everyone in Production", then "Copy incident summary" | The default and the segment override are off; a Markdown incident brief is on your clipboard. Run `node simulate-incident.mjs healthy` to clear the alert and `node seed.mjs` to restore the demo |
| Hover `new_checkout`, click **Alert rule**, choose Production | A YAML tab with a Prometheus rule and Alertmanager receiver for that flag, also on your clipboard |
| Click the cloud icon in the Code audit view | Code references published; open the flag in Flagsmith to see them |

`simulate-incident.mjs` plays the role of a monitoring tool. In production, Grafana, Alertmanager, Datadog or any system that can call a webhook sends the same request to the Feature Health webhook. For Prometheus and Alertmanager, hover a flag and click **Alert rule** to get the configuration.

## CLI and CI

```bash
cd flaglens
npm ci
npm run compile
node out/cli.js scan --dir ../demo-app                       # offline: every flag key found
node out/cli.js check --dir ../demo-app --project "Toggle Wars Demo"
node out/cli.js publish-refs --dir ../demo-app --project "Toggle Wars Demo"
```

`check` exits with status 1 when code reads flags missing from Flagsmith (`--fail-on missing,unhealthy,stale` to widen it) and prints GitHub annotations when run in GitHub Actions. Configuration comes from `FLAGSMITH_URL`, `FLAGSMITH_API_KEY` and `FLAGSMITH_PROJECT`. Ready-made jobs for [GitHub Actions](docs/ci/github-actions.yml) and [GitLab CI](docs/ci/gitlab-ci.yml) are in `docs/ci`.

## How it works

```mermaid
flowchart LR
  code[Your code] -->|scanned locally| ext[FlagLens in VS Code]
  cli[FlagLens CLI in CI] -->|same scanner| api
  ext -->|Admin API: flags, states, tags, versions| api[Flagsmith API]
  ext -->|Code References| api
  mon[Monitoring: Grafana, Alertmanager...] -->|Feature Health webhook| api
  api --> stack[(Self-hosted stack: API and dashboard, task processor, Postgres)]
```

- The scanner reads JavaScript, TypeScript, Vue, Svelte, Python, Go, Java, Kotlin, C#, Ruby, PHP, Swift, Dart and Rust files and recognises the Flagsmith SDKs' call shapes (`isFeatureEnabled`, `hasFeature`, `getFeatureValue`, `is_feature_enabled`, `useFlags([...])` and more). Teams with wrappers add their own patterns with `flaglens.extraPatterns`.
- FlagLens polls the Admin API every 15 seconds (configurable), four times less often while VS Code is in the background, and catches up as soon as you return. It retries with backoff when the instance is slow or still starting. Override details are fetched only for flags with an open alert.
- Toggles use the versioned-environments API automatically when an environment has feature versioning enabled.

## Repository layout

```
flaglens/        VS Code extension and CLI (TypeScript, no runtime dependencies)
  src/           api client, scanner, editor features, views, CLI, tests
demo-app/        a small storefront reading flags through three SDKs; setup, seed and incident scripts
self-hosted/     Docker Compose for open-source Flagsmith (secrets via .env, see .env.example)
docs/            screenshots and CI examples
```

## Security notes

- The organisation API key lives in VS Code secret storage and is only sent to the Flagsmith URL you entered.
- Code References uploads send file paths, line numbers and flag names, never source code.
- Every production change asks for confirmation; the kill switch always does.
- Text that comes from Flagsmith or from a Feature Health alert (flag names, descriptions, values, alert reasons and links) is escaped before it appears in a hover, so it cannot add links or run commands.
- The open-source edition's organisation keys have admin rights. Use a dedicated key and revoke it when you are done.

## Limitations

- Hovers and the sidebar show how many segment and identity overrides a flag has; the kill switch names and turns off the ones that are on. The segments' rules themselves are not shown.
- "Changed before the alert" uses the time the environment default last changed. It does not say who changed it.
- Flagsmith's Code References API currently accepts only `github` as the provider, so permalinks to other hosts may not resolve, although references still appear in Flagsmith.
- The CLI needs network access to the Flagsmith instance, so a CI job checking a laptop-only instance will not reach it.

## Troubleshooting

| Problem | Fix |
|---|---|
| `docker compose` fails because port 8000 is in use | Free port 8000, or in `self-hosted/docker-compose.yml` change `"8000:8000"` to `"8080:8000"` and `FLAGSMITH_DOMAIN` to `localhost:8080`, then use http://localhost:8080 everywhere. |
| FlagLens cannot reach Flagsmith | The containers may still be starting; wait 30 seconds. `docker ps` should list three containers whose names start with `flaglens`. |
| `setup.mjs` says it could not create `admin@example.com` | That account already exists. Set `FLAGSMITH_ADMIN_EMAIL` and `FLAGSMITH_ADMIN_PASSWORD` to its login and run it again. |
| `seed.mjs` says the project was not found | The name must match exactly, or pass your own project name as the argument. |
| Windows: "npm.ps1 cannot be loaded" | PowerShell's execution policy blocks npm's script; use `npm.cmd` instead of `npm`. |
| Windows PowerShell 5: "The token '&&' is not a valid statement separator" | Run the commands one per line, as written in this README. |
| A Feature Health alert takes a while to show | FlagLens polls every 15 seconds; set `flaglens.pollSeconds` as low as 5 for demos. |

## Development

```bash
cd flaglens
npm ci
npm test            # compile and run the unit tests
npm run package     # build flaglens-<version>.vsix
npm run dev         # open VS Code with FlagLens loaded from source and the demo app as workspace
```

On Windows PowerShell, use `npm.cmd` if `npm` is blocked by the execution policy.

## License

MIT. FlagLens is a community project and is not affiliated with Flagsmith.
