// End-to-end edge-case tests for Flag Responder's kill switch and restore, against a real Flagsmith.
// It runs the extension's own code (extension/out) on throwaway things it creates in your project:
// two environments ("zz e2e classic", "zz e2e versioned") when the key may create them, and flags
// and a segment named zz_e2e_*. Your own flags are never written to. Everything it created is
// deleted at the end (pass --keep to keep it, or run "node e2e.mjs --cleanup" to only clean up).
//
// Usage (PowerShell), from demo-app, after "npm run compile" in extension:
//   $env:FLAGSMITH_API_KEY="<organisation API key>"; node e2e.mjs ["Project name"]
// Results are printed and written to e2e-results.json.

import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';

const require = createRequire(import.meta.url);
const { FlagsmithClient, explainReason, errorText } = require('../extension/out/api.js');
const { killEverywhere, restoreEverywhere } = require('../extension/out/incidentOps.js');

const root = (process.env.FLAGSMITH_URL ?? 'http://localhost:8000').replace(/\/+$/, '');
const base = `${root}/api/v1`;
const key = process.env.FLAGSMITH_API_KEY;
const keep = process.argv.includes('--keep');
const cleanupOnly = process.argv.includes('--cleanup');
const projectName = process.argv.slice(2).find((a) => !a.startsWith('--')) ?? 'Flag Responder Demo';
const PREFIX = 'zz_e2e_';
if (!key) {
  console.error('Set FLAGSMITH_API_KEY to an organisation API key first.');
  process.exit(1);
}
const client = new FlagsmithClient(base, key);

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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- results ----------
const results = [];
async function check(id, title, fn) {
  const started = Date.now();
  try {
    const note = await fn();
    results.push({ id, title, status: 'PASS', note: note ?? '', ms: Date.now() - started });
    console.log(`PASS  ${id}  ${title}${note ? `  (${note})` : ''}`);
  } catch (err) {
    const status = err?.skip ? 'SKIP' : 'FAIL';
    results.push({ id, title, status, note: String(err?.message ?? err), ms: Date.now() - started });
    console.log(`${status}  ${id}  ${title}\n      ${String(err?.message ?? err).slice(0, 400)}`);
  }
}
function expect(cond, message) {
  if (!cond) {
    throw new Error(message);
  }
}
const skip = (message) => Object.assign(new Error(message), { skip: true });

// ---------- helpers ----------
const valueOf = (v) => (v && typeof v === 'object' ? (v.string_value ?? v.integer_value ?? v.boolean_value ?? null) : (v ?? null));

/** Every state of one flag in one environment, keyed by what it applies to, for before/after comparisons. */
async function snapshot(env, featureId) {
  const states = await list(`/features/featurestates/?environment=${env.id}&feature=${featureId}`);
  const links = await list(`/features/feature-segments/?environment=${env.id}&feature=${featureId}`);
  const segmentOf = new Map(links.map((l) => [l.id, l.segment_name ?? l.segment]));
  const out = {};
  for (const s of states) {
    const target = s.identity ? `identity:${s.identity?.id ?? s.identity}` : s.feature_segment ? `segment:${segmentOf.get(s.feature_segment?.id ?? s.feature_segment)}` : 'default';
    out[target] = {
      enabled: s.enabled,
      value: valueOf(s.feature_state_value),
      mv: (s.multivariate_feature_state_values ?? []).map((m) => `${m.multivariate_feature_option}:${m.percentage_allocation}`).sort().join(','),
    };
  }
  return out;
}
const canon = (o) => JSON.stringify(Object.keys(o).sort().map((k) => [k, o[k]]));
const same = (a, b) => canon(a) === canon(b);
const diff = (a, b) => JSON.stringify({ before: a, after: b });

/** What Flagsmith itself serves one user (transient identity: nothing stored). */
async function served(env, identifier, traits, featureName) {
  const flags = await client.evaluateFor(env, identifier, traits);
  return flags.find((f) => f.feature.name === featureName);
}

async function waitFor(fn, what, ms = 30000) {
  const until = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) {
      return v;
    }
    if (Date.now() > until) {
      throw new Error(`timed out waiting for ${what}`);
    }
    await sleep(1000);
  }
}

// ---------- set-up: throwaway environments, flags and a segment in your project ----------
let project;
const env = {};
const feature = {};
let proSegment;
const identities = {};
const createdEnvs = [];
const cleanups = [];

async function findProject() {
  const projects = await list('/projects/');
  project = projects.find((p) => p.name === projectName) ?? (projects.length === 1 ? projects[0] : undefined);
  expect(project, `project "${projectName}" not found; pass its name: node e2e.mjs "My project"`);
}

/** Removes everything named zz e2e / zz_e2e_ in the project, from this run or an earlier one that crashed. */
async function cleanup() {
  for (const fn of cleanups.reverse()) {
    await fn().catch(() => {});
  }
  const envs = await list(`/environments/?project=${project.id}`);
  for (const e of envs.filter((x) => x.name.startsWith('zz e2e'))) {
    await api('DELETE', `/environments/${e.api_key}/`).catch((err) => console.log(`could not delete environment ${e.name}: ${err.message}`));
  }
  for (const f of (await list(`/projects/${project.id}/features/?page_size=999`)).filter((x) => x.name.startsWith(PREFIX))) {
    await api('DELETE', `/projects/${project.id}/features/${f.id}/`).catch((err) => console.log(`could not delete flag ${f.name}: ${err.message}`));
  }
  for (const sg of (await list(`/projects/${project.id}/segments/`)).filter((x) => x.name.startsWith(PREFIX))) {
    await api('DELETE', `/projects/${project.id}/segments/${sg.id}/`).catch((err) => console.log(`could not delete segment ${sg.name}: ${err.message}`));
  }
}

async function setup() {
  await findProject();
  await cleanup();
  const existing = await list(`/environments/?project=${project.id}`);
  // Throwaway environments if the key may create them, otherwise your own (only zz_e2e_ flags are written).
  for (const [slot, name] of [['Classic', 'zz e2e classic'], ['Versioned', 'zz e2e versioned']]) {
    try {
      env[slot] = await api('POST', '/environments/', { name, project: project.id });
      createdEnvs.push(env[slot]);
    } catch (err) {
      const reuse = slot === 'Classic' ? existing.find((e) => !e.use_v2_feature_versioning) : existing.find((e) => e.use_v2_feature_versioning);
      env[slot] = reuse ?? { name, noEnv: `could not create an environment (${err.message.slice(0, 80)}) and none of yours fits` };
      if (reuse) {
        env[slot] = { ...reuse, reused: true };
      }
    }
  }
  if (env.Versioned.api_key && !env.Versioned.reused && !env.Versioned.use_v2_feature_versioning) {
    try {
      await api('POST', `/environments/${env.Versioned.api_key}/enable-v2-versioning/`);
      env.Versioned = await waitFor(async () => {
        const e = await api('GET', `/environments/${env.Versioned.api_key}/`);
        return e.use_v2_feature_versioning ? e : undefined;
      }, 'v2 versioning to switch on');
    } catch (err) {
      env.Versioned.noEnv = `could not switch on v2 versioning (${err.message.slice(0, 120)})`;
    }
  }
  proSegment = await api('POST', `/projects/${project.id}/segments/`, {
    name: `${PREFIX}pro`,
    project: project.id,
    rules: [{ type: 'ALL', rules: [{ type: 'ANY', conditions: [{ property: 'plan', operator: 'EQUAL', value: 'pro' }] }] }],
  });
  const create = (name, body) => api('POST', `/projects/${project.id}/features/`, { name: PREFIX + name, description: 'Flag Responder e2e test, deleted when the test ends', ...body });
  feature.text = await create('text', { default_enabled: false, initial_value: 'hello' });
  feature.off = await create('off', { default_enabled: false, initial_value: null });
  feature.mv = await create('mv', {
    default_enabled: false,
    initial_value: 'a',
    type: 'MULTIVARIATE',
    multivariate_options: [{ type: 'unicode', string_value: 'b', default_percentage_allocation: 30 }],
  });
  feature.ab = await create('ab', { default_enabled: false, initial_value: 'control' });

  for (const e of Object.values(env).filter((x) => x.api_key && !x.noEnv)) {
    // Default on, a segment override with its own value, and an identity override with its own value.
    for (const f of [feature.text, feature.mv]) {
      const state = (await client.listFeatureStates(e.api_key)).find((x) => x.feature === f.id);
      await client.setEnabled(e, state, true);
    }
    const proValue = { type: 'unicode', string_value: 'pro-value' };
    await api('POST', `/environments/${e.api_key}/features/${feature.text.id}/create-segment-override/`, {
      enabled: true,
      feature_state_value: proValue,
      feature_segment: { segment: proSegment.id },
    }).catch(() =>
      // Versioned environments may only take overrides through a new version.
      api('POST', `/environments/${e.id}/features/${feature.text.id}/versions/`, {
        publish_immediately: true,
        feature_states_to_create: [{ feature_segment: { segment: proSegment.id }, enabled: true, feature_state_value: proValue }],
      }),
    );
    const who = await api('POST', `/environments/${e.api_key}/identities/`, { identifier: `${PREFIX}user-${e.id}` });
    identities[e.name] = who;
    cleanups.push(() => api('DELETE', `/environments/${e.api_key}/identities/${who.id}/`));
    const identityState = (value) =>
      api('POST', `/environments/${e.api_key}/identities/${who.id}/featurestates/`, { feature: feature.text.id, enabled: true, feature_state_value: value });
    await identityState('id-value').catch(() => identityState({ type: 'unicode', string_value: 'id-value' }));
  }
}

// ---------- the tests ----------
async function incidentTests(e, tag) {
  const ready = () => {
    if (e.noEnv) {
      throw skip(e.noEnv);
    }
  };
  let before;
  let plan;

  await check(`${tag}1`, `${e.name}: kill switch turns off the default, a segment override and an identity override`, async () => {
    ready();
    before = await snapshot(e, feature.text.id);
    expect(before.default?.enabled && before[`segment:${PREFIX}pro`]?.enabled && Object.keys(before).some((k) => k.startsWith('identity:')), `set-up not as expected: ${JSON.stringify(before)}`);
    plan = await killEverywhere(client, e, feature.text.id);
    expect(plan.problems.length === 0, `problems: ${plan.problems.join('; ')}`);
    expect(plan.default && plan.segments === 1 && plan.identities === 1, `result: ${JSON.stringify(plan)}`);
    const after = await snapshot(e, feature.text.id);
    expect(Object.values(after).every((s) => !s.enabled), `still on: ${JSON.stringify(after)}`);
    return `turned off default, ${plan.segments} segment, ${plan.identities} identity`;
  });

  await check(`${tag}2`, `${e.name}: Flagsmith serves the flag off to every kind of user after the kill`, async () => {
    ready();
    const users = [
      ['anonymous-shopper', []],
      ['pro-shopper', [{ trait_key: 'plan', trait_value: 'pro' }]],
      [`${PREFIX}user-${e.id}`, []],
    ];
    const on = [];
    for (const [id, traits] of users) {
      const f = await served(e, id, traits, `${PREFIX}text`);
      if (f?.enabled) {
        on.push(`${id} (${f.reason})`);
      }
    }
    expect(!on.length, `still served on to: ${on.join(', ')}`);
  });

  await check(`${tag}3`, `${e.name}: kill keeps each override's value, so restore can bring it back unchanged`, async () => {
    ready();
    const after = await snapshot(e, feature.text.id);
    const changed = Object.keys(before).filter((k) => before[k].value !== after[k]?.value);
    expect(!changed.length, `values changed for ${changed.join(', ')}: ${diff(before, after)}`);
  });

  await check(`${tag}4`, `${e.name}: restore puts back exactly the earlier state (on/off and values)`, async () => {
    ready();
    const r = await restoreEverywhere(client, e, feature.text.id, plan);
    expect(r.problems.length === 0, `problems: ${r.problems.join('; ')}`);
    const after = await snapshot(e, feature.text.id);
    expect(same(before, after), diff(before, after));
    const pro = await served(e, 'pro-shopper', [{ trait_key: 'plan', trait_value: 'pro' }], `${PREFIX}text`);
    expect(pro?.enabled && valueOf(pro.feature_state_value) === 'pro-value', `pro user gets ${JSON.stringify(pro)}`);
    return `pro user: ${explainReason(pro.reason)}`;
  });

  await check(`${tag}5`, `${e.name}: kill switch on a flag that is already off writes nothing and plans nothing`, async () => {
    ready();
    const s0 = await snapshot(e, feature.off.id);
    const r = await killEverywhere(client, e, feature.off.id);
    expect(!r.default && !r.segments && !r.identities && !r.pausedExperiment && !r.problems.length, JSON.stringify(r));
    expect(same(s0, await snapshot(e, feature.off.id)), 'state changed');
  });

  await check(`${tag}6`, `${e.name}: kill and restore keep a multivariate flag's split (30% "b")`, async () => {
    ready();
    const s0 = await snapshot(e, feature.mv.id);
    expect(s0.default?.mv, `no split in set-up: ${JSON.stringify(s0)}`);
    const k = await killEverywhere(client, e, feature.mv.id);
    expect(!k.problems.length, k.problems.join('; '));
    const s1 = await snapshot(e, feature.mv.id);
    expect(s1.default.mv === s0.default.mv, `split changed by the kill: ${diff(s0, s1)}`);
    const r = await restoreEverywhere(client, e, feature.mv.id, k);
    expect(!r.problems.length, r.problems.join('; '));
    const s2 = await snapshot(e, feature.mv.id);
    expect(same(s0, s2), `not the same after restore: ${diff(s0, s2)}`);
    return `split ${s0.default.mv}`;
  });

  await check(`${tag}7`, `${e.name}: restore after someone turned the default back on by hand: no error, rest comes back`, async () => {
    ready();
    const s0 = await snapshot(e, feature.text.id);
    const k = await killEverywhere(client, e, feature.text.id);
    const defaultState = (await client.listFeatureStates(e.api_key)).find((s) => s.feature === feature.text.id);
    await client.setEnabled(e, defaultState, true);
    const r = await restoreEverywhere(client, e, feature.text.id, k);
    expect(!r.problems.length, r.problems.join('; '));
    expect(!r.default, 'restore should not have rewritten the default');
    const s1 = await snapshot(e, feature.text.id);
    expect(same(s0, s1), diff(s0, s1));
  });

  await check(`${tag}8`, `${e.name}: restore after the segment override was deleted: skipped, no error`, async () => {
    ready();
    const k = await killEverywhere(client, e, feature.text.id);
    const links = await list(`/features/feature-segments/?environment=${e.id}&feature=${feature.text.id}`);
    const link = links.find((l) => l.segment === proSegment.id);
    if (e.use_v2_feature_versioning) {
      await api('POST', `/environments/${e.id}/features/${feature.text.id}/versions/`, { publish_immediately: true, segment_ids_to_delete_overrides: [proSegment.id] });
    } else {
      await api('DELETE', `/features/feature-segments/${link.id}/`);
    }
    const r = await restoreEverywhere(client, e, feature.text.id, k);
    expect(!r.problems.length, r.problems.join('; '));
    const s = await snapshot(e, feature.text.id);
    expect(!s[`segment:${PREFIX}pro`], 'override came back from the dead');
    expect(s.default.enabled && Object.entries(s).filter(([k2]) => k2.startsWith('identity:')).every(([, v]) => v.enabled), JSON.stringify(s));
    return `restored default + ${r.identities} identity, skipped the deleted override`;
  });
}

async function hiddenFlagTest() {
  const e = env.Classic;
  await check('H1', 'Classic: with "hide disabled flags" on, an off flag is missing from what users get', async () => {
    if (e.noEnv || e.reused) {
      throw skip('needs a throwaway environment (this one is yours, so its settings are left alone)');
    }
    await api('PATCH', `/environments/${e.api_key}/`, { name: e.name, project: project.id, hide_disabled_flags: true });
    const k = await killEverywhere(client, e, feature.text.id);
    const f = await served(e, 'anonymous-shopper', [], `${PREFIX}text`);
    await restoreEverywhere(client, e, feature.text.id, k);
    await api('PATCH', `/environments/${e.api_key}/`, { name: e.name, project: project.id, hide_disabled_flags: false });
    expect(!f, `Flagsmith still returned it: ${JSON.stringify(f)}`);
    return 'Check a user now says "off (this environment hides disabled flags)" instead of "not served"';
  });
}

async function experimentTests() {
  const e = env.Classic;
  let experiment;
  await check('X0', 'Classic: set up an A/B test on zz_e2e_ab (100% of users, 50/50)', async () => {
    if (e.noEnv || e.reused) {
      throw skip('needs a throwaway environment, so your own A/B tests and warehouse are left alone');
    }
    const version = await api('GET', '/version/').catch(() => ({}));
    if (version.experimentation_enabled === false) {
      throw skip('Experimentation is not enabled on this instance');
    }
    const variant = await api('POST', `/projects/${project.id}/features/${feature.ab.id}/mv-options/`, {
      feature: feature.ab.id,
      type: 'unicode',
      string_value: 'variant',
      default_percentage_allocation: 0,
      key: 'variant',
    });
    await api('POST', `/environments/${e.api_key}/warehouse-connections/`, { warehouse_type: 'postgres', name: 'Flagsmith database', config: { source: 'flagsmith_database' } });
    const metric = await api('POST', `/environments/${e.api_key}/experiment-metrics/`, {
      name: 'Purchases',
      description: 'e2e',
      aggregation: 'occurrence',
      direction: 'up',
      definition: { version: 1, event: 'purchase' },
    });
    experiment = await api('POST', `/environments/${e.api_key}/experiments/`, {
      feature: feature.ab.id,
      name: 'e2e test',
      hypothesis: 'e2e',
      metrics: [{ metric: metric.id, expected_direction: 'increase' }],
      experiment_rollout: {
        enabled: true,
        rollout_percentage: 100,
        feature_state_value: { type: 'string', value: 'control' },
        multivariate_feature_state_values: [{ multivariate_feature_option: variant.id, percentage_allocation: 50 }],
      },
    });
    cleanups.push(() => api('DELETE', `/environments/${e.api_key}/experiments/${experiment.id}/`));
    await client.startExperiment(e, experiment.id);
    const f = await served(e, 'shopper-1', [], `${PREFIX}ab`);
    expect(f?.enabled, `A/B test not serving the flag: ${JSON.stringify(f)}`);
    return `experiment ${experiment.id}, shopper-1 gets ${f.feature_state_value} (${f.reason})`;
  });
  const need = () => {
    if (!experiment) {
      throw skip('no A/B test');
    }
  };

  let plan;
  await check('X1', 'Classic: kill switch pauses the A/B test and takes its traffic, without the 409 on its system segment', async () => {
    need();
    plan = await killEverywhere(client, e, feature.ab.id);
    expect(!plan.problems.length, plan.problems.join('; '));
    expect(plan.pausedExperiment?.paused && plan.pausedExperiment?.trafficOff, JSON.stringify(plan));
    const x = await client.getExperiment(e, experiment.id);
    expect(x.status === 'paused' && !x.experiment_rollout.enabled, `experiment is ${x.status}, rollout ${x.experiment_rollout?.enabled}`);
  });

  await check('X2', 'Classic: after the kill, no user in the A/B test gets the flag', async () => {
    need();
    const on = [];
    for (let i = 0; i < 20; i++) {
      const f = await served(e, `shopper-${i}`, [], `${PREFIX}ab`);
      if (f?.enabled) {
        on.push(`shopper-${i}`);
      }
    }
    expect(!on.length, `still on for ${on.length}/20: ${on.slice(0, 5).join(', ')}`);
  });

  await check('X3', 'Classic: restore when someone already resumed the test by hand: no error, traffic back', async () => {
    need();
    await client.startExperiment(e, experiment.id);
    const r = await restoreEverywhere(client, e, feature.ab.id, plan);
    expect(!r.problems.length, r.problems.join('; '));
    const x = await client.getExperiment(e, experiment.id);
    expect(x.status === 'running' && x.experiment_rollout.enabled, `experiment is ${x.status}, rollout ${x.experiment_rollout?.enabled}`);
    const f = await served(e, 'shopper-1', [], `${PREFIX}ab`);
    expect(f?.enabled, 'test users do not get the flag back');
  });

  await check('X4', 'Classic: restore after the test was completed since the kill: reported, not retried, no crash', async () => {
    need();
    const k = await killEverywhere(client, e, feature.ab.id);
    // Completing asks what to do with the winner; try the likely choices and report which one worked.
    let decided;
    const tried = [];
    for (const decision of ['keep_control', 'control', 'rollback', 'roll_back', 'none', 'rollout', 'variant']) {
      try {
        await api('POST', `/environments/${e.api_key}/experiments/${experiment.id}/complete/`, { rollout_decision: decision });
        decided = decision;
        break;
      } catch (err) {
        tried.push(`${decision}: ${err.message.slice(-120)}`);
      }
    }
    expect(decided, `could not complete the test: ${tried.join(' | ')}`);
    const r = await restoreEverywhere(client, e, feature.ab.id, k);
    expect(r.problems.some((p) => /completed/.test(p)), `expected a "completed" note, got: ${JSON.stringify(r.problems)}`);
    expect(r.retry === false, 'should not keep the plan for a retry');
    return `completed with rollout_decision "${decided}"; restore said: ${r.problems.join('; ')}`;
  });
}

async function projectWideAlertTest() {
  await check('A1', 'An alert sent without an environment is stored project-wide (environment null)', async () => {
    let provider = (await list(`/projects/${project.id}/feature-health/providers/`)).find((p) => p.name === 'Webhook');
    if (!provider) {
      provider = await api('POST', `/projects/${project.id}/feature-health/providers/`, { name: 'Webhook' });
    }
    const send = (status) =>
      fetch(provider.webhook_url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ feature: feature.text.name, status, reason: { text_blocks: [{ text: 'e2e project-wide alert' }], url_blocks: [] } }),
      });
    const res = await send('unhealthy');
    expect(res.ok, `webhook answered ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const event = await waitFor(async () => (await client.listHealthEvents(project.id)).find((x) => x.feature === feature.text.id && x.type === 'UNHEALTHY'), 'the event', 15000);
    await send('healthy');
    expect(event.environment === null, `stored for environment ${event.environment}`);
    return 'Flag Responder now shows such alerts in every environment where the flag is on';
  });
}

async function connectionTests() {
  await check('N1', 'A wrong API key gives a readable error, not a crash', async () => {
    const bad = new FlagsmithClient(base, 'not-a-real-key');
    try {
      await bad.listProjects();
    } catch (err) {
      const text = errorText(err);
      expect(/40[13]/.test(text), text);
      return text;
    }
    throw new Error('a wrong key was accepted');
  });
  await check('N2', 'An address where nothing is listening fails fast with a readable error', async () => {
    const t0 = Date.now();
    try {
      await new FlagsmithClient('http://127.0.0.1:9/api/v1', key).listProjects();
    } catch (err) {
      const seconds = (Date.now() - t0) / 1000;
      expect(seconds < 16, `took ${seconds}s`);
      return `${errorText(err).slice(0, 60)} after ${seconds.toFixed(1)}s`;
    }
    throw new Error('no error');
  });
}

// ---------- run ----------
const t0 = Date.now();
if (cleanupOnly) {
  await findProject();
  await cleanup();
  console.log('Removed the e2e environments, flags and segment.');
  process.exit(0);
}
try {
  await check('S0', 'Set up throwaway environments, flags and a segment', async () => {
    await setup();
    return Object.entries(env)
      .map(([slot, e]) => `${slot}: ${e.noEnv ? `skipped (${e.noEnv})` : `${e.name}${e.reused ? ' (yours, only zz_e2e_ flags written)' : ''}${e.use_v2_feature_versioning ? ', v2' : ''}`}`)
      .join('; ');
  });
  if (feature.text) {
    await incidentTests(env.Classic, 'C');
    await incidentTests(env.Versioned, 'V');
    await hiddenFlagTest();
    await experimentTests();
    await projectWideAlertTest();
  }
  await connectionTests();
} finally {
  let cleaned = keep ? 'kept (--keep)' : 'not needed';
  if (project && !keep) {
    cleaned = await cleanup().then(
      async () => {
        const left = [
          ...(await list(`/environments/?project=${project.id}`)).filter((x) => x.name.startsWith('zz e2e')).map((x) => x.name),
          ...(await list(`/projects/${project.id}/features/?page_size=999`)).filter((x) => x.name.startsWith(PREFIX)).map((x) => x.name),
          ...(await list(`/projects/${project.id}/segments/`)).filter((x) => x.name.startsWith(PREFIX)).map((x) => x.name),
        ];
        return left.length ? `left behind: ${left.join(', ')} (run: node e2e.mjs --cleanup)` : 'everything the test created was deleted';
      },
      (err) => `did not finish (${err.message}); run: node e2e.mjs --cleanup`,
    );
    console.log(`Clean-up: ${cleaned}`);
  }
  const counts = results.reduce((a, r) => ({ ...a, [r.status]: (a[r.status] ?? 0) + 1 }), {});
  console.log(`\n${counts.PASS ?? 0} passed, ${counts.FAIL ?? 0} failed, ${counts.SKIP ?? 0} skipped in ${((Date.now() - t0) / 1000).toFixed(0)}s`);
  writeFileSync(new URL('./e2e-results.json', import.meta.url), JSON.stringify({ at: new Date().toISOString(), flagsmith: root, cleanup: cleaned, results }, null, 2));
}
