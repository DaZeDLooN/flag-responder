# Flag Responder

**Handle Flagsmith incidents from VS Code, at the line of code that reads the flag.**

[![CI](https://github.com/DaZeDLooN/flag-responder/actions/workflows/ci.yml/badge.svg)](https://github.com/DaZeDLooN/flag-responder/actions/workflows/ci.yml) [![Release](https://img.shields.io/github/v/release/DaZeDLooN/flag-responder)](https://github.com/DaZeDLooN/flag-responder/releases/latest) [![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

When monitoring says a feature is broken, Flag Responder puts the alert on the `if` statement that reads the flag, shows who is still getting it, and turns it off for all of them in one confirmed step, pausing any A/B test running on it. When the alert clears, it turns back on exactly what it turned off and resumes the test. Day to day, it shows each flag's live state and A/B test results above the code that checks it, asks Flagsmith which value any user gets and why, and catches flag keys that don't exist in Flagsmith.

It is built for self-hosted, open-source Flagsmith, which the quick start runs for you with Docker.

**▶ Watch the demo (about 3 minutes):** [youtu.be/pnM0yXy3pho](https://youtu.be/pnM0yXy3pho), covering an incident end to end: alert on the code, kill switch with an A/B test, Flagsmith's confirmation, and exact restore.

New to feature flags, or want the long version? The [wiki](https://github.com/DaZeDLooN/flag-responder/wiki) explains it from zero with diagrams, and the [interactive explainer](https://dazedloon.github.io/flag-responder/explainer/) lets you break a feature and try the kill switch in your browser.

**Jump to:** [Quick start](#quick-start-about-5-minutes) · [Try the demo](#try-the-demo) · [How Flagsmith is used](#how-flagsmith-is-used) · [CLI and CI](#cli-and-ci) · [Testing](#testing) · [Troubleshooting](#troubleshooting)

![Flag Responder showing flag state above each flag check, a stale flag and a missing flag](docs/images/overview.png)

## Why I built it

A flag incident usually goes like this. An alert fires, someone works out which flag it is about, finds the code, opens the dashboard and switches the flag off. With Flagsmith there is a trap in that last step: Flagsmith checks identity overrides first, then segment overrides, then the environment default. Switch off only the default and everyone in an override keeps getting the broken code. And once the problem is fixed, someone has to remember which overrides were on before.

Flag Responder handles that whole loop in the editor:

1. **The alert lands on the line.** A Flagsmith Feature Health alert (from Prometheus, Grafana or any webhook) turns the `if` that reads the flag red, and tells you when the flag last changed, for example "changed 4 minutes before the alert".
2. **Off for everyone, not just the default.** The kill switch lists who still gets the flag (the default, each segment override, each identity override, an A/B test's traffic) and turns all of them off in one confirmed step, on normal and versioned environments. A running A/B test is paused too, so the broken period stays out of its results. Then it reads the flag back from Flagsmith to confirm nobody still gets it.
3. **The team gets the facts.** One click copies a Markdown incident summary: the alert, who still had the flag, when it changed, and links to each line that reads it.
4. **Back to how it was.** When Feature Health reports the flag healthy again, Flag Responder offers to turn back on exactly what the kill switch turned off, and nothing else, and resumes the A/B test.
5. **"Is this user still on the broken code?"** Type a user id and traits, and Flagsmith's own evaluation answers, for every environment: on or off, which value, and why (the default, a segment, an identity override, a percentage split or an A/B test). Nothing is saved in Flagsmith.
6. **Alerts that know which flag they are about.** One command writes the Prometheus rule and Alertmanager receiver for any flag, with the labels Flagsmith expects.

### How it compares

| | LaunchDarkly or PostHog VS Code extension | Turning the flag off in the dashboard | Flag Responder |
|---|---|---|---|
| Works with self-hosted Flagsmith | No, their own platforms | Yes | Yes |
| Flag state and unknown keys in the editor | Yes | No | Yes |
| Production alert shown on the line of code | No | No | Yes |
| Turns off segment and identity overrides too | n/a | One at a time | Yes, in one step |
| Puts back exactly what was turned off | n/a | From memory | Yes |
| Writes the alert rule that feeds it | n/a | No | Yes |
| Pauses a running A/B test during the incident and resumes it after | n/a | By hand, in another screen | Yes |
| A/B test results above the code | PostHog yes, LaunchDarkly no | No | Yes, Flagsmith Experimentation |

Hosted platforms such as LaunchDarkly can also roll a flag back automatically when a metric breaks. Flag Responder keeps a person in the loop instead, and brings the decision to the developer who owns the code, on Flagsmith you run yourself. Flagsmith has no official editor extension.

## What it does

### Alert-to-line kill switch
When a Feature Health provider reports a flag unhealthy, Flag Responder notifies you, opens the exact check and turns the status bar red. The kill switch then checks who still gets the flag, not just the environment default, and turns off every part that is on in one confirmed step. No dashboard hunt, no deploy.

![Kill switch: still on for segment internal_staff and an A/B test although the default is off; the test will be paused](docs/images/kill-switch.png)

**Copy incident summary** puts a Markdown brief on the clipboard for Slack or an issue: the alert and its links, who still gets the flag, when it last changed, and permalinks to every line that reads it.

![The alert on the line: red underline, red status bar and the Feature Health notification](docs/images/incident-notification.png)

### Who still gets the flag? Ask Flagsmith
**Check a user** (in the flag's hover, its right-click menu, or after the kill switch) takes a user id and traits such as `priya@example.com plan=pro` and asks Flagsmith's own evaluation which value that user gets in each environment, and why: `Production: ON, because of segment internal_staff`. It uses a transient identity, so nothing is stored. It is the quickest way to prove that a fix reached the users you care about, and to understand why one customer sees something the others don't.

### A/B tests next to the code
With Flagsmith Experimentation, the code lens above a flag check shows its A/B test and the leader so far, for example `A/B test "One-page checkout" running · one_page +48%, 93% chance to win`, and the hover lists every variant with its users, conversion, lift, 95% interval and chance to win. During an incident the kill switch pauses the test, so a broken variant's bad period doesn't skew the result, and the restore resumes it.

### Restore after the incident
The kill switch remembers exactly what it turned off. When Feature Health reports the flag healthy again, a notification offers to turn those back on: the same default, the same segment overrides, the same identity overrides. A code lens and the hover offer the same while it waits.

![Restore: turns back on exactly the segment override and the A/B test the kill switch turned off](docs/images/restore.png) Anything already back on stays as it is, and so does everything the kill switch did not touch. Versioned environments work too, because overrides are matched by segment and identity rather than by feature-state id.

### Alert rules for any flag
Feature Health only helps if your monitoring knows which flag an alert is about. **Create a Prometheus alert rule** (in the flag's hover, its right-click menu in the sidebar, or the Command Palette) sets up the project's Alertmanager-compatible Feature Health provider if it is missing, then copies a ready rule and receiver: the `flagsmith_feature` and `flagsmith_environment` labels, the exact environment name, the webhook URL and `send_resolved: true`, so the flag goes healthy again when the alert clears. You only write the query.

### Flag state where you read it
A code lens above every flag check shows its state in the current environment with a one-click toggle and a ✓/✗ summary across all environments. Hover for every environment's state and value, tags, references and a dashboard link.

![Hover: the A/B test with each variant's users, conversion, lift and chance to win, then every environment's state](docs/images/hover.png)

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

| Flag Responder feature | Flagsmith capability |
|---|---|
| Flag state, hover, toggles, audit | Admin API: projects, environments, features, feature states, tags |
| Toggles in versioned environments | Feature versioning (v2 versions API) |
| Missing-flag quick fix | Admin API: create feature |
| Stale and unhealthy markers | `STALE` and `UNHEALTHY` system tags |
| Kill switch and incident alerts | Feature Health events and the webhook provider |
| A/B tests in the code lens and hover; pause and resume during incidents | Flagsmith Experimentation: experiments, metrics, Bayesian results (lift, 95% interval, chance to win), pause and start |
| Check a user | Flagsmith's SDK identity evaluation with transient identities and traits, including the evaluation reason and experiment membership |
| Demo traffic for the A/B test | Warehouse connection on Flagsmith's own Postgres, the events API (`$flag_exposure` and `purchase`), exposure and result refresh |
| Restore after the incident | `HEALTHY` Feature Health events; overrides matched by segment and identity id, so it works across feature versions |
| Kill switch that covers every override | Segment overrides (feature segments) and identity overrides, through both the classic and the v2 versioning APIs |
| Override counts in hovers and the sidebar | Per-environment feature listing (`num_segment_overrides`, `num_identity_overrides`) |
| "Changed 4 minutes before the alert" | Feature state `updated_at` compared with the Feature Health event time |
| Alert rule for a flag | Feature Health providers API (the Grafana provider accepts Alertmanager webhooks) |
| Publishing references | Code References API |
| One-command local instance and demo | Open-source Flagsmith Docker image; `setup.mjs` uses the sign-up, organisation, project, environment and API key endpoints |

The same checks run in CI through the CLI, so a pull request that reads a flag missing from Flagsmith fails before it merges.

## Quick start (about 5 minutes)

You need Docker, Node.js 18 or later and VS Code 1.90 or later. Commands are the same on macOS, Linux and Windows unless marked.

**1. Start open-source Flagsmith** (pinned to 2.295.2, with Experimentation switched on) on http://localhost:8000. The first start downloads the images, so give it a few minutes.

```bash
cd self-hosted
docker compose -p flag-responder up -d
```

**2. Create the demo account, project and flags** with one command:

```bash
cd ../demo-app
node setup.mjs
```

It waits for Flagsmith, signs up the admin account `admin@example.com` with a random password, creates the `Flag Responder Demo` project with Development and Production, creates an organisation API key and loads the demo flags. That includes an A/B test, "One-page checkout", running on half of Production with some simulated shopper traffic, so it has results to show. At the end it prints the dashboard login and the key. Keep both private.

<details>
<summary>Prefer to click through the dashboard, or already have an account?</summary>

To reuse an existing account, set `FLAGSMITH_ADMIN_EMAIL` and `FLAGSMITH_ADMIN_PASSWORD` before `node setup.mjs`.

To do it by hand: open http://localhost:8000 and sign up (the first user becomes the admin), create a project named `Flag Responder Demo`, then open Organisation settings, API Keys, and create a key. Then load the demo flags:

```bash
# macOS and Linux
export FLAGSMITH_API_KEY=<your key>
node seed.mjs
```

```powershell
# Windows PowerShell
$env:FLAGSMITH_API_KEY="<your key>"
node seed.mjs
```

</details>

**3. Install Flag Responder.** Download `flag-responder-v0.7.2.vsix` from the [latest release](https://github.com/DaZeDLooN/flag-responder/releases/latest), then:

```bash
code --install-extension flag-responder-v0.7.2.vsix
```

Or in VS Code: Extensions view, `...` menu, Install from VSIX. To build it yourself instead, see [Development](#development).

**4. Connect.** Open the `demo-app` folder in VS Code, run **Flag Responder: Connect to Flagsmith** from the Command Palette, keep `http://localhost:8000` and paste the key that setup printed. The key goes into VS Code's secret storage (your OS keychain), never into settings or files.

You should now see flag states above the checks in `demo-app/src/checkout.ts`. Carry on with the demo below.

### Try the demo

The incident steps run scripts that need the key in your terminal; `setup.mjs` prints the line to paste (`export FLAGSMITH_API_KEY=...`, or `$env:FLAGSMITH_API_KEY="..."` in PowerShell).

| Do this | You should see |
|---|---|
| Open `demo-app/src/checkout.ts` | Flag state above each check; `legacy_cart` marked stale; `new_chekout` underlined as missing |
| Put the cursor on `new_chekout`, open the lightbulb | "Change to new_checkout" and "Create in Flagsmith" |
| Click "toggle" on `new_checkout` | It flips in Flagsmith within a second; the dashboard agrees |
| Click the status bar, choose Production, toggle | Amber status bar and a confirmation dialog |
| Hover `new_checkout` on line 12 | The A/B test "One-page checkout" with each variant's users, conversion and chance to win |
| Click **Check a user** in the hover, type `priya@example.com` | `Production: ON, because of segment internal_staff`; with `sam@gmail.com` it is off, or in the A/B test |
| Run `node simulate-incident.mjs unhealthy` in `demo-app` | Within 15 seconds: notification, red status bar, red line and a 🔥 "turn off in Production" lens. `new_checkout` is off by default in Production but on for the `internal_staff` segment, and Flag Responder counts that as live |
| Click the 🔥 lens | The dialog quotes the alert, says when the flag last changed, shows "Still on for segment internal_staff and A/B test "One-page checkout"", and says the test will be paused |
| Confirm "Turn off for everyone in Production" | "Flagsmith confirms nobody in Production gets new_checkout now", and the A/B test is paused. **Check a user** `priya@example.com` now says off |
| Run `node simulate-incident.mjs healthy` | Within 15 seconds: "healthy again", and the line above the check says "Kill switch turned this off in Production — turn back on for segment internal_staff and A/B test …". Click it and confirm: `internal_staff` and the A/B test's shoppers get the flag again and the test is running, exactly as before the incident |
| Hover `new_checkout`, click **Alert rule**, choose Production | A YAML tab with a Prometheus rule and Alertmanager receiver for that flag, also on your clipboard |
| Click the cloud icon in the Code audit view | Code references published; open the flag in Flagsmith to see them |

`simulate-incident.mjs` plays the role of a monitoring tool. In production, Grafana, Alertmanager, Datadog or any system that can call a webhook sends the same request to the Feature Health webhook. For Prometheus and Alertmanager, hover a flag and click **Alert rule** to get the configuration.

## CLI and CI

```bash
cd extension
npm ci
npm run compile
node out/cli.js scan --dir ../demo-app                       # offline: every flag key found
node out/cli.js check --dir ../demo-app --project "Flag Responder Demo"
node out/cli.js publish-refs --dir ../demo-app --project "Flag Responder Demo"
```

`check` exits with status 1 when code reads flags missing from Flagsmith (`--fail-on missing,unhealthy,stale` to widen it) and prints GitHub annotations when run in GitHub Actions. Configuration comes from `FLAGSMITH_URL`, `FLAGSMITH_API_KEY` and `FLAGSMITH_PROJECT`. Ready-made jobs for [GitHub Actions](docs/ci/github-actions.yml) and [GitLab CI](docs/ci/gitlab-ci.yml) are in `docs/ci`.

## How it works

```mermaid
flowchart LR
  code[Your code] -->|scanned locally| ext[Flag Responder in VS Code]
  cli[Flag Responder CLI in CI] -->|same scanner| api
  ext -->|Admin API: flags, states, tags, versions| api[Flagsmith API]
  ext -->|Code References| api
  mon[Monitoring: Grafana, Alertmanager...] -->|Feature Health webhook| api
  api --> stack[(Self-hosted stack: API and dashboard, task processor, Postgres)]
```

- The scanner reads JavaScript, TypeScript, Vue, Svelte, Python, Go, Java, Kotlin, C#, Ruby, PHP, Swift, Dart and Rust files and recognises the Flagsmith SDKs' call shapes (`isFeatureEnabled`, `hasFeature`, `getFeatureValue`, `is_feature_enabled`, `useFlags([...])` and more). Teams with wrappers add their own patterns with `flaglens.extraPatterns`.
- Flag Responder polls the Admin API every 15 seconds (configurable), four times less often while VS Code is in the background, and catches up as soon as you return. It retries with backoff when the instance is slow or still starting. Override details are fetched only for flags with an open alert.
- Toggles use the versioned-environments API automatically when an environment has feature versioning enabled.

## Repository layout

```
extension/       VS Code extension and CLI (TypeScript, no runtime dependencies)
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
- Restore works from the VS Code workspace where the kill switch ran, which keeps the record of what was turned off.
- A/B test results need events from your app: the Flagsmith SDKs send them with events enabled (for Node, `@flagsmith/nodejs` 9.1 or later). The demo's seed sends simulated shopper events instead.
- Flag keys are found with patterns, not a parser, so a same-named call from another library (say `user.hasFeature("billing")`) is read as a Flagsmith flag check. Calls inside comments are listed but never reported as unknown flags.
- The kill switch pauses every A/B test serving the flag, but restore remembers one per flag and environment; Flagsmith runs one test per flag at a time, so this only matters if that changes.
- Setting names start with `flaglens.`, the project's earlier name, so existing settings keep working.
- Flagsmith's Code References API currently accepts only `github` as the provider, so permalinks to other hosts may not resolve, although references still appear in Flagsmith.
- The CLI needs network access to the Flagsmith instance, so a CI job checking a laptop-only instance will not reach it.

## Troubleshooting

| Problem | Fix |
|---|---|
| `docker compose` fails because port 8000 is in use | Free port 8000, or in `self-hosted/docker-compose.yml` change `"8000:8000"` to `"8080:8000"` and `FLAGSMITH_DOMAIN` to `localhost:8080`, then use http://localhost:8080 everywhere. |
| Flag Responder cannot reach Flagsmith | The containers may still be starting; wait 30 seconds. `docker ps` should list three containers whose names start with `flag-responder`. |
| `setup.mjs` says it could not create `admin@example.com` | That account already exists. Set `FLAGSMITH_ADMIN_EMAIL` and `FLAGSMITH_ADMIN_PASSWORD` to its login and run it again. |
| `seed.mjs` says the project was not found | The name must match exactly, or pass your own project name as the argument. |
| Windows: "npm.ps1 cannot be loaded" | PowerShell's execution policy blocks npm's script; use `npm.cmd` instead of `npm`. |
| Windows PowerShell 5: "The token '&&' is not a valid statement separator" | Run the commands one per line, as written in this README. |
| A Feature Health alert takes a while to show | Flag Responder polls every 15 seconds; set `flaglens.pollSeconds` as low as 5 for demos. |

## Development

```bash
cd extension
npm ci
npm test            # compile and run the unit tests
npm run package     # build flag-responder-<version>.vsix
npm run dev         # open VS Code with Flag Responder loaded from source and the demo app as workspace
```

On Windows PowerShell, use `npm.cmd` if `npm` is blocked by the execution policy.

## Testing

Two layers, both run against the same kill switch and restore code the extension uses.

**Unit tests** (`npm test`, 52 tests, run in CI) script Flagsmith's answers to cover the awkward cases: a write Flagsmith refuses halfway through a kill (the rest still goes off, and the failure is reported), versioned environments, an A/B test started a moment before the kill, Experimentation switched off, a test that was completed, deleted or resumed by hand before the restore, overrides deleted in between, flag calls left in comments, and traits like `zip=01234`.

**Live end-to-end tests** run against your own self-hosted Flagsmith:

```powershell
cd extension; npm run compile; cd ../demo-app
$env:FLAGSMITH_API_KEY="<organisation API key>"
node e2e.mjs                 # or: node e2e.mjs "My project"
```

It creates two throwaway environments (one with feature versioning), `zz_e2e_` flags and a segment, runs 26 cases, then deletes everything it created. Your own flags are never written to. The cases check what Flagsmith actually serves to users afterwards, not just the API responses:

| Area | Checked live |
|---|---|
| Kill switch | Default, segment and identity overrides all go off; anonymous, segment and identity users are all served off; each override keeps its value; a flag that is already off is left alone |
| Restore | Exactly the earlier state comes back, values and multivariate splits included; skips an override deleted since; leaves a default someone turned back on by hand |
| Versioned environments | All of the above again, through new versions |
| A/B tests | The kill pauses the test and takes its traffic without touching its system segment; no user in the test gets the flag; restore copes with a test resumed or completed by hand |
| Other | "Hide disabled flags" environments; alerts sent without an environment; a wrong API key; an address where nothing listens |

Last run on Flagsmith 2.295.2: 26 passed. `node e2e.mjs --cleanup` removes anything left behind by an interrupted run.

## License

MIT. Flag Responder is a community project and is not affiliated with Flagsmith.
