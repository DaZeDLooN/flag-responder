# Flag Responder for Flagsmith

Handle Flagsmith incidents at the line of code that reads the flag. A Feature Health alert turns that line red, one confirmed click turns the flag off for everyone (segment and identity overrides and A/B test traffic included), and when the alert clears it turns back on exactly what it turned off. It also shows live flag state above every flag check and catches flag keys that do not exist. Built for self-hosted, open-source Flagsmith; works with any instance, including Flagsmith SaaS.

Community extension, not affiliated with Flagsmith.

## What it does

- **Alert-to-line kill switch.** When a Feature Health provider (Grafana, Alertmanager or any webhook) marks a flag unhealthy, Flag Responder flags the line that checks it, turns the status bar red and says when the flag last changed relative to the alert. One confirmed click turns the flag off for everyone in that environment: the default and every segment and identity override that is on.
- **Restore after the incident.** The kill switch remembers what it turned off. When Feature Health reports the flag healthy again, Flag Responder offers to turn exactly those back on, and nothing else.
- **Check a user.** Ask Flagsmith's own evaluation which value any user gets in each environment, and why: the default, a segment, an identity override, a split or an A/B test. Nothing is stored.
- **A/B tests next to the code.** With Flagsmith Experimentation, see each flag's test and its leading variant above the check, with lift and chance to win in the hover. The kill switch pauses a running test and the restore resumes it.
- **Incident summary.** Copy a Markdown brief with the alert, who still gets the flag, when it last changed and permalinks to every line that reads it.
- **Alert rules in one click.** Create a Prometheus alerting rule and Alertmanager receiver for any flag and environment, with the labels and webhook URL Flagsmith Feature Health expects. Flag Responder sets up the Feature Health provider if the project has none.
- **Flag state above every flag check.** A code lens shows whether the flag is on in your current environment, with a one-click toggle and a summary across all environments.
- **Catches the silent-fallback bug.** If code checks a flag key that does not exist in Flagsmith, the SDK quietly returns "off". Flag Responder underlines it, suggests the closest real key and can create the flag for you.
- **Hover for the full picture.** Every environment's state, value and override counts, tags, the number of references in your workspace and a link to the dashboard.
- **Code audit view.** Unhealthy flags, flags missing in Flagsmith, stale flags still checked in code, and flags nothing reads any more.
- **Production guard.** Toggling in any environment whose name contains "prod" asks for confirmation, and the status bar turns amber while you look at production.
- **Code References from any repository.** Publish where each flag is used to Flagsmith's Code References from a local checkout, without GitHub Actions.
- **Run Flagsmith locally.** One command starts a self-hosted Flagsmith with Docker Compose.

## Getting started

1. Run **Flag Responder: Start a local self-hosted Flagsmith (Docker)**, or use an instance you already have.
2. In Flagsmith, create an Organisation API key (Organisation settings, API Keys).
3. Run **Flag Responder: Connect to Flagsmith**, enter the URL (for example `http://localhost:8000`) and the key. The key is kept in VS Code's secret storage, never in settings or files.

## Supported files

Flag Responder scans JavaScript, TypeScript, Vue, Svelte, Python, Go, Java, Kotlin, C#, Ruby, PHP, Swift, Dart and Rust files for the Flagsmith SDK calls `hasFeature`, `isFeatureEnabled`, `is_feature_enabled`, `getFeatureValue`, `get_feature_value`, `getFlag`, `flagsmith.getValue` and React `useFlags([...])`. Add your own wrappers with the `flaglens.extraPatterns` setting.

## Settings

| Setting | Default | Meaning |
|---|---|---|
| `flaglens.pollSeconds` | 15 | How often to refresh flags, in seconds (minimum 5). 0 turns polling off. Polling slows to a quarter while VS Code is in the background. |
| `flaglens.codeLens` | true | Show flag state above flag checks. |
| `flaglens.confirmToggle` | production | Ask before toggling: `production`, `always` or `never`. The kill switch always asks. |
| `flaglens.extraPatterns` | [] | Regular expressions whose first capture group is a flag key. |

## Limitations

- Hovers show how many segment and identity overrides a flag has, not the segments' rules.
- "Changed before the alert" uses the time the environment default last changed, not who changed it.
- Flagsmith's Code References API currently accepts only `github` as the provider, so permalinks for other hosts may not resolve.
- The organisation API key has admin rights. Use a dedicated key and revoke it when you no longer need it.

## License

MIT
