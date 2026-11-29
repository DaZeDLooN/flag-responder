// Seeds a Flagsmith project with the flags the demo app uses.
// Usage (PowerShell):
//   $env:FLAGSMITH_URL="http://localhost:8000"; $env:FLAGSMITH_API_KEY="<organisation API key>"; node seed.mjs "Flag Responder Demo"
// Safe to run more than once: existing flags and tags are reused.

const base = (process.env.FLAGSMITH_URL ?? 'http://localhost:8000').replace(/\/+$/, '') + '/api/v1';
const key = process.env.FLAGSMITH_API_KEY;
const projectName = process.argv[2] ?? 'Flag Responder Demo';
if (!key) {
  console.error('Set FLAGSMITH_API_KEY to an organisation API key first.');
  process.exit(1);
}

async function api(method, path, body) {
  const res = await fetch(base + path, {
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
const list = async (path) => {
  const d = await api('GET', path);
  return Array.isArray(d) ? d : d.results;
};

const FLAGS = [
  { name: 'new_checkout', description: 'One-page checkout rewrite', on: ['Development'] },
  { name: 'legacy_cart', description: 'Old multi-step cart, kept as a fallback', on: ['Development', 'Production'], stale: true },
  { name: 'dark_mode', description: 'Dark theme for the storefront', on: ['Development', 'Production'] },
  { name: 'promo_banner', description: 'Homepage promo banner', value: 'Black Friday: 30% off everything', on: ['Development'] },
  { name: 'ai_search', description: 'Semantic search powered by embeddings', on: [] },
  { name: 'holiday_theme_2025', description: 'Last year\'s holiday theme. Nobody reads this any more.', on: [] },
];

// Without a name, the only project the key can see is fine too.
const projects = await list('/projects/');
const project =
  projects.find((p) => p.name === projectName) ?? (!process.argv[2] && projects.length === 1 ? projects[0] : undefined);
if (!project) {
  throw new Error(`Project "${projectName}" not found. Run setup.mjs, or pass your project's name: node seed.mjs "My project"`);
}
const envs = await list(`/environments/?project=${project.id}`);
console.log(`Project ${project.name} (#${project.id}), environments: ${envs.map((e) => e.name).join(', ')}`);

let tags = await list(`/projects/${project.id}/tags/`);
let staleTag = tags.find((t) => /^stale$/i.test(t.label));
if (!staleTag) {
  staleTag = await api('POST', `/projects/${project.id}/tags/`, { label: 'stale', color: '#ed8936' });
}

const existing = new Map((await list(`/projects/${project.id}/features/?page_size=999`)).map((f) => [f.name, f]));
for (const flag of FLAGS) {
  let feature = existing.get(flag.name);
  if (!feature) {
    feature = await api('POST', `/projects/${project.id}/features/`, {
      name: flag.name,
      description: flag.description,
      default_enabled: false,
      initial_value: flag.value ?? null,
      tags: flag.stale ? [staleTag.id] : [],
    });
    console.log(`created ${flag.name}`);
  } else {
    console.log(`exists  ${flag.name}`);
  }
  for (const env of envs) {
    const states = await list(`/environments/${env.api_key}/featurestates/?feature=${feature.id}`);
    const state = states.find((s) => s.feature === feature.id && !s.identity && !s.feature_segment);
    const want = flag.on.includes(env.name);
    if (state && state.enabled !== want) {
      await api('PATCH', `/environments/${env.api_key}/featurestates/${state.id}/`, { enabled: want });
    }
  }
}
// Staff dog-food the new checkout in Production through a segment override, as teams often do.
// The kill switch has to turn this off too: Flagsmith evaluates segment overrides before the default.
const SEGMENT = 'internal_staff';
let segment = (await list(`/projects/${project.id}/segments/`)).find((s) => s.name === SEGMENT);
if (!segment) {
  segment = await api('POST', `/projects/${project.id}/segments/`, {
    name: SEGMENT,
    project: project.id,
    rules: [{ type: 'ALL', rules: [{ type: 'ANY', conditions: [{ property: 'email', operator: 'CONTAINS', value: '@example.com' }] }] }],
  });
  console.log(`created segment ${SEGMENT}`);
}
const production = envs.find((e) => /prod/i.test(e.name));
const checkout = (await list(`/projects/${project.id}/features/?page_size=999`)).find((f) => f.name === 'new_checkout');
if (production && checkout) {
  const links = await list(`/features/feature-segments/?environment=${production.id}&feature=${checkout.id}`);
  const ours = links.find((l) => l.segment === segment.id);
  if (!ours) {
    await api('POST', `/environments/${production.api_key}/features/${checkout.id}/create-segment-override/`, {
      enabled: true,
      feature_state_value: { type: 'unicode', string_value: null },
      feature_segment: { segment: segment.id },
    });
    console.log(`new_checkout is on for ${SEGMENT} in ${production.name}`);
  } else {
    // Re-seeding restores the demo: staff see the new checkout again.
    const states = await list(`/features/featurestates/?environment=${production.id}&feature=${checkout.id}`);
    for (const s of states.filter((x) => x.feature_segment === ours.id && !x.enabled)) {
      await api('PUT', `/features/featurestates/${s.id}/`, {
        enabled: true,
        feature: checkout.id,
        environment: production.id,
        feature_segment: s.feature_segment,
        feature_state_value: s.feature_state_value,
      });
    }
  }
}
// An A/B test on the same flag: half of Production shoppers are in "One-page checkout", split
// between the classic checkout (control) and the one-page checkout (variant "one_page").
// Needs Flagsmith Experimentation, which ../self-hosted/docker-compose.yml switches on.
if (production && checkout) {
  try {
    await seedExperiment(production, checkout);
  } catch (err) {
    console.log(`Skipped the A/B test (${err.message.slice(0, 120)}). Is EXPERIMENTATION_ENABLED set?`);
  }
}

async function seedExperiment(env, feature) {
  const options = await list(`/projects/${project.id}/features/${feature.id}/mv-options/`);
  let variant = options.find((o) => o.key === 'one_page' || o.string_value === 'one_page');
  if (!variant) {
    variant = await api('POST', `/projects/${project.id}/features/${feature.id}/mv-options/`, {
      feature: feature.id,
      type: 'unicode',
      string_value: 'one_page',
      default_percentage_allocation: 0,
      key: 'one_page',
    });
  } else if (variant.key !== 'one_page') {
    // Exposures carry the variant's key, so it needs one.
    variant = await api('PUT', `/projects/${project.id}/features/${feature.id}/mv-options/${variant.id}/`, { ...variant, feature: feature.id, key: 'one_page' });
  }
  // Experiment events are stored in Flagsmith's own Postgres.
  const warehouses = await api('GET', `/environments/${env.api_key}/warehouse-connections/`);
  if (!(Array.isArray(warehouses) ? warehouses : warehouses.results ?? []).length) {
    await api('POST', `/environments/${env.api_key}/warehouse-connections/`, {
      warehouse_type: 'postgres',
      name: 'Flagsmith database',
      config: { source: 'flagsmith_database' },
    });
  }
  let metric = (await list(`/environments/${env.api_key}/experiment-metrics/?page_size=999`)).find((m) => m.definition?.event === 'purchase');
  if (!metric) {
    metric = await api('POST', `/environments/${env.api_key}/experiment-metrics/`, {
      name: 'Purchases',
      description: 'Shoppers who completed a purchase',
      aggregation: 'occurrence',
      direction: 'up',
      definition: { version: 1, event: 'purchase' },
    });
  }
  const experiments = await list(`/environments/${env.api_key}/experiments/?page_size=100`);
  let experiment = experiments.find((x) => (x.feature?.id ?? x.feature) === feature.id && x.status !== 'completed');
  if (!experiment) {
    experiment = await api('POST', `/environments/${env.api_key}/experiments/`, {
      feature: feature.id,
      name: 'One-page checkout',
      hypothesis: 'A one-page checkout lifts purchases',
      metrics: [{ metric: metric.id, expected_direction: 'increase' }],
      experiment_rollout: {
        enabled: true,
        rollout_percentage: 50,
        feature_state_value: { type: 'string', value: 'classic' },
        multivariate_feature_state_values: [{ multivariate_feature_option: variant.id, percentage_allocation: 50 }],
      },
    });
    console.log('created A/B test "One-page checkout" (50% of Production shoppers, classic vs one_page)');
  }
  // Re-seeding resets the demo: the test gets its traffic back (a kill switch may have taken it) and runs.
  const full = await api('GET', `/environments/${env.api_key}/experiments/${experiment.id}/`);
  const rollout = full.experiment_rollout;
  if (rollout && !rollout.enabled) {
    await api('PATCH', `/environments/${env.api_key}/experiments/${experiment.id}/rollout/`, {
      enabled: true,
      rollout_percentage: rollout.rollout_percentage,
      feature_state_value: rollout.feature_state_value,
      multivariate_feature_state_values: rollout.multivariate_feature_state_values,
    });
  }
  if (full.status !== 'running') {
    await api('POST', `/environments/${env.api_key}/experiments/${experiment.id}/start/`);
    console.log('A/B test "One-page checkout" is running');
  }
  const current = await api('GET', `/environments/${env.api_key}/experiments/${experiment.id}/results/`);
  if (!current.results?.payload) {
    await simulateShoppers(env, experiment.id);
  }
}

// Plays the storefront: asks Flagsmith which checkout each shopper gets, then records what the
// SDK would (a $flag_exposure, and a purchase for some shoppers) through Flagsmith's events API.
// The one-page checkout converts a little better, so the test has a leader.
async function simulateShoppers(env, experimentId) {
  const root = base.replace(/\/api\/v1$/, '');
  const events = [];
  for (let i = 1; i <= 300; i++) {
    const identifier = `shopper-${i}`;
    const res = await fetch(`${base}/identities/`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Environment-Key': env.api_key },
      body: JSON.stringify({ identifier, traits: [], transient: true }),
    });
    const flag = (await res.json()).flags?.find((f) => f.feature.name === 'new_checkout');
    if (!flag?.metadata?.experiment?.in_experiment || !flag.variant) {
      continue;
    }
    const now = Date.now();
    events.push({ event: '$flag_exposure', feature_name: 'new_checkout', identifier, value: flag.variant, traits: null, metadata: { experiment_id: experimentId }, timestamp: now });
    if (Math.random() < (flag.variant === 'one_page' ? 0.34 : 0.22)) {
      events.push({ event: 'purchase', feature_name: null, identifier, value: null, traits: null, metadata: {}, timestamp: now + 1000 });
    }
  }
  const res = await fetch(`${root}/api/v1/events`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-environment-key': env.api_key },
    body: JSON.stringify({ events }),
  });
  if (!res.ok) {
    throw new Error(`events API returned ${res.status}`);
  }
  await api('POST', `/environments/${env.api_key}/experiments/${experimentId}/exposures/refresh/`);
  await api('POST', `/environments/${env.api_key}/experiments/${experimentId}/results/refresh/`);
  console.log(`sent ${events.length} shopper events; results appear in Flag Responder within a minute`);
}

console.log('Done. Open the demo-app folder in VS Code with Flag Responder.');
