// Seeds a Flagsmith project with the flags the demo app uses.
// Usage (PowerShell):
//   $env:FLAGSMITH_URL="http://localhost:8000"; $env:FLAGSMITH_API_KEY="<organisation API key>"; node seed.mjs "Toggle Wars Demo"
// Safe to run more than once: existing flags and tags are reused.

const base = (process.env.FLAGSMITH_URL ?? 'http://localhost:8000').replace(/\/+$/, '') + '/api/v1';
const key = process.env.FLAGSMITH_API_KEY;
const projectName = process.argv[2] ?? 'Toggle Wars Demo';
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

const project = (await list('/projects/')).find((p) => p.name === projectName);
if (!project) {
  throw new Error(`Project "${projectName}" not found. Create it in the dashboard first.`);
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
console.log('Done. Open the demo-app folder in VS Code with FlagLens.');
