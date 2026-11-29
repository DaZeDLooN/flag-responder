// Plays the part of a monitoring system (Grafana, Alertmanager, Datadog...) for the demo:
// sends a Feature Health alert to Flagsmith's webhook provider for this project.
//
// Usage (PowerShell, from demo-app):
//   $env:FLAGSMITH_API_KEY="<organisation API key>"
//   node simulate-incident.mjs unhealthy            # new_checkout breaks in Production
//   node simulate-incident.mjs healthy              # the alert resolves
//   node simulate-incident.mjs unhealthy dark_mode Development
//
// The organisation API key is only used to find or create the webhook. The alert itself
// goes to the webhook URL, exactly as an external monitoring tool would send it.

const base = (process.env.FLAGSMITH_URL ?? 'http://localhost:8000').replace(/\/+$/, '');
const key = process.env.FLAGSMITH_API_KEY;
const [status = 'unhealthy', feature = 'new_checkout', environment = 'Production'] = process.argv.slice(2);
const projectName = process.env.FLAGSMITH_PROJECT ?? 'Flag Responder Demo';

if (!key) {
  console.error('Set FLAGSMITH_API_KEY to an organisation API key first.');
  process.exit(1);
}
if (!['unhealthy', 'healthy'].includes(status)) {
  console.error('First argument must be "unhealthy" or "healthy".');
  process.exit(1);
}

async function api(method, path, body) {
  const res = await fetch(`${base}/api/v1${path}`, {
    method,
    headers: { Authorization: `Api-Key ${key}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`${method} ${path} -> ${res.status} ${text.slice(0, 300)}`);
  }
  return text ? JSON.parse(text) : undefined;
}
const list = (d) => (Array.isArray(d) ? d : d.results);

// Without FLAGSMITH_PROJECT, the only project the key can see is fine too.
const projects = list(await api('GET', '/projects/'));
const project =
  projects.find((p) => p.name === projectName) ??
  (!process.env.FLAGSMITH_PROJECT && projects.length === 1 ? projects[0] : undefined);
if (!project) {
  throw new Error(`Project "${projectName}" not found. Set FLAGSMITH_PROJECT to your project's name.`);
}
let provider = list(await api('GET', `/projects/${project.id}/feature-health/providers/`)).find((p) => p.name === 'Webhook');
if (!provider) {
  provider = await api('POST', `/projects/${project.id}/feature-health/providers/`, { name: 'Webhook' });
  console.log('Created a Webhook Feature Health provider for the project.');
}

const event =
  status === 'unhealthy'
    ? {
        feature,
        environment,
        status,
        reason: {
          text_blocks: [{ title: 'Checkout error rate', text: '12.4% of checkouts failing (threshold 2%)' }],
          url_blocks: [{ title: 'Alert dashboard', url: 'http://localhost:3000/d/checkout' }],
        },
      }
    : { feature, environment, status, reason: { text_blocks: [{ text: 'Error rate back under 2%' }], url_blocks: [] } };

const res = await fetch(provider.webhook_url, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(event),
});
if (!res.ok) {
  throw new Error(`Webhook returned ${res.status}: ${(await res.text()).slice(0, 300)}`);
}
console.log(`Sent: ${feature} is ${status} in ${environment}. Flag Responder picks it up on its next refresh.`);
