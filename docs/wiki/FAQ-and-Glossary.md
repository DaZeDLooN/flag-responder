# FAQ and Glossary

## FAQ

**Does it work with Flagsmith SaaS, not just self-hosted?**
The client works against any Flagsmith instance. It's built and tested on the open-source, self-hosted version (2.295.2), and the demo, Docker setup and live tests target that.

**Do I need Experimentation?**
No. Without it, A/B test features simply don't appear. The kill switch still turns off the default and all overrides.

**Is my API key safe?**
It's stored in VS Code's secret storage (your OS keychain), never in settings, files or logs. Use an organisation key with access to only what you need.

**Why does an alert take a few seconds to show?**
Flagsmith can't push to the editor, so Flag Responder checks every `flaglens.pollSeconds` (15 by default).

**Can a teammate restore what my kill switch turned off?**
Not yet. The record of what was turned off lives in the VS Code workspace where the kill switch ran. They can still turn things on by hand in Flagsmith. Sharing records is on the [[Contributing and Ideas]] list.

**What if Flagsmith is down during an incident?**
Then nothing can change the flag, the dashboard included. Every request gives up after 15 seconds with a clear message. Your SDKs keep serving their last known or default values.

**Will the kill switch touch flags I didn't choose?**
No. It only changes the flag you confirmed, in the environment you confirmed, and only the `enabled` switch, never values.

**Why are settings called `flaglens.*`?**
FlagLens was the project's first name. Keeping the prefix means existing settings keep working.

## Glossary

| Term | Meaning |
|---|---|
| **A/B test / experiment** | Flagsmith Experimentation: splits a share of users between control and variant(s) and measures a metric |
| **Code lens** | The small grey line VS Code shows above a line of code. Flag Responder puts flag state and actions there |
| **Code References** | Flagsmith feature that shows where in your repositories each flag is read |
| **Feature Health** | Flagsmith feature that records alerts (unhealthy/healthy) about a flag from monitoring tools |
| **Identity override** | A flag setting for exactly one user |
| **Kill switch** | Flag Responder's "turn this flag off for everyone in this environment", overrides and A/B tests included |
| **Live** | On for at least someone: the default, an override or an A/B test |
| **Multivariate flag** | A flag whose value is split between variants by percentage |
| **Read-back** | After the kill switch, asking Flagsmith again whether anyone still gets the flag |
| **Restore record** | What the kill switch turned off, kept so the restore can turn back on exactly that |
| **Segment override** | A flag setting for every user matching a segment's rules |
| **System segment** | A hidden segment Flagsmith creates to serve an A/B test (`experiment-<id>-rollout`) |
| **Transient identity** | A user Flagsmith evaluates without storing, used by "Check a user" |
| **Versioned environment** | An environment with v2 feature versioning: every change is a new published version |
