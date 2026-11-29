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
console.log('Done. Open the demo-app folder in VS Code with Flag Responder.');
