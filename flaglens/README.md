# FlagLens for Flagsmith

See, audit and toggle your Flagsmith feature flags without leaving VS Code. Built for self-hosted Flagsmith first, and works with any instance, including Flagsmith SaaS.

Community extension, not affiliated with Flagsmith.

## What it does

- **Flag state above every flag check.** A code lens shows whether the flag is on in your current environment, with a one-click toggle and a summary across all environments.
- **Catches the silent-fallback bug.** If code checks a flag key that does not exist in Flagsmith, the SDK quietly returns "off". FlagLens underlines it, suggests the closest real key and can create the flag for you.
- **Hover for the full picture.** Every environment's state and value, tags, the number of references in your workspace and a link to the dashboard.
- **Code audit view.** Flags missing in Flagsmith, stale flags still checked in code, unhealthy flags and flags nothing reads any more.
- **Production guard.** Toggling in any environment whose name contains "prod" asks for confirmation, and the status bar turns amber while you look at production.
- **Feature Health in the editor.** When a Feature Health provider marks a flag unhealthy, the check in your code is flagged with the reason.
- **Code References from any repository.** Publish where each flag is used to Flagsmith's Code References from a local checkout, without GitHub Actions.
- **Run Flagsmith locally.** One command starts a self-hosted Flagsmith with Docker Compose.

## Getting started

1. Run **FlagLens: Start a local self-hosted Flagsmith (Docker)**, or use an instance you already have.
2. In Flagsmith, create an Organisation API key (Organisation settings, API Keys).
3. Run **FlagLens: Connect to Flagsmith**, enter the URL (for example `http://localhost:8000`) and the key. The key is kept in VS Code's secret storage, never in settings or files.

## Supported SDK call shapes

`hasFeature`, `isFeatureEnabled`, `is_feature_enabled`, `getFeatureValue`, `get_feature_value`, `getFlag`, `flagsmith.getValue` and React `useFlags([...])`, across JavaScript, TypeScript, Python, Go, Java, Kotlin, C#, Ruby, PHP, Swift, Dart and Rust files. Add your own wrappers with the `flaglens.extraPatterns` setting.

## Settings

| Setting | Default | Meaning |
|---|---|---|
| `flaglens.pollSeconds` | 15 | How often to refresh flags. 0 turns polling off. |
| `flaglens.codeLens` | true | Show flag state above flag checks. |
| `flaglens.confirmToggle` | production | Ask before toggling: `production`, `always` or `never`. |
| `flaglens.extraPatterns` | [] | Regular expressions whose first capture group is a flag key. |

## Limitations

- Segment and identity overrides are not shown yet; FlagLens shows each environment's default state.
- Flagsmith's Code References API currently accepts only `github` as the provider, so permalinks for other hosts may not resolve.
- The organisation API key has admin rights. Use a dedicated key and revoke it when you no longer need it.

## License

MIT
