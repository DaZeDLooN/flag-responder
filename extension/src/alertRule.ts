// Builds a Prometheus alerting rule and an Alertmanager receiver that report a flag's health to
// Flagsmith Feature Health (its "Grafana" provider, which accepts Alertmanager webhooks).
// Verified against Flagsmith 2.295.2: the flagsmith_environment label must match the
// environment's name exactly; any other value marks the flag unhealthy project-wide.

export interface AlertRuleInput {
  flag: string;
  environment: string;
  webhookUrl: string;
}

/** "new_checkout" -> "NewCheckoutUnhealthy", a valid Prometheus alert name. */
export function alertName(flag: string): string {
  const words = flag.split(/[^A-Za-z0-9]+/).filter(Boolean);
  const name = words.map((w) => w[0].toUpperCase() + w.slice(1)).join('') || 'Flag';
  return `${/^[A-Za-z_]/.test(name) ? name : `Flag${name}`}Unhealthy`;
}

/** A YAML double-quoted string. JSON string escaping is valid YAML. */
function q(value: string): string {
  return JSON.stringify(value);
}

export function alertRuleYaml({ flag, environment, webhookUrl }: AlertRuleInput): string {
  return `# Flag Responder: alerting for the Flagsmith flag ${q(flag)} in ${q(environment)}.
# When this alert fires, Flagsmith marks the flag unhealthy (Feature Health) and Flag Responder
# shows it on the line that checks the flag. Keep the webhook URL secret.

# 1. Prometheus alerting rule: add it to your rules file.
#    Replace expr with the query that tells you this feature is unhealthy.
groups:
  - name: flagsmith-feature-health
    rules:
      - alert: ${alertName(flag)}
        expr: 'sum(rate(http_requests_total{code=~"5.."}[5m])) / sum(rate(http_requests_total[5m])) > 0.02'
        for: 2m
        labels:
          flagsmith_feature: ${q(flag)}
          flagsmith_environment: ${q(environment)}
        annotations:
          summary: ${q(`${flag} is unhealthy in ${environment}`)}
          description: "Error rate is above 2%."
---
# 2. Alertmanager receiver and route: add them to alertmanager.yml.
receivers:
  - name: flagsmith-feature-health
    webhook_configs:
      - url: ${q(webhookUrl)}
        send_resolved: true

route:
  routes:
    - receiver: flagsmith-feature-health
      matchers:
        - flagsmith_feature=${q(flag)}
      continue: true
`;
}
