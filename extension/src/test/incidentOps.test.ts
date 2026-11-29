// Edge cases of the kill switch and its restore, against a scripted Flagsmith: refused writes,
// A/B tests that start, finish or resume behind our back, and Experimentation switched off.
import { afterEach, test } from 'node:test';
import * as assert from 'node:assert/strict';
import { Environment, FlagsmithClient, KillResult, parseUserSpec } from '../api';
import { killEverywhere, restoreEverywhere } from '../incidentOps';

interface Call {
  method: string;
  path: string;
  body?: unknown;
}

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const API = 'http://flagsmith.test/api/v1';

/** A fake Flagsmith: `route` answers [status, body] per call, or undefined for the defaults below. */
function flagsmith(route: (c: Call) => [number, unknown] | undefined, states = onStates, links = segmentLinks): Call[] {
  const calls: Call[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const call: Call = {
      method: init?.method ?? 'GET',
      path: String(input).replace(API, ''),
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    };
    calls.push(call);
    const [status, body] = route(call) ?? defaults(call, states, links);
    return new Response(status === 204 ? null : JSON.stringify(body), { status });
  }) as typeof fetch;
  return calls;
}

function defaults(c: Call, states: unknown, links: unknown): [number, unknown] {
  if (c.method === 'GET' && c.path.startsWith('/features/featurestates/')) {
    return [200, states];
  }
  if (c.method === 'GET' && c.path.startsWith('/features/feature-segments/')) {
    return [200, links];
  }
  if (c.method === 'GET' && c.path.startsWith('/environments/prodKey/experiments/?')) {
    return [200, { results: [], next: null }];
  }
  return [200, {}];
}

const normal: Environment = { id: 7, name: 'Production', api_key: 'prodKey', project: 1 };
const versioned: Environment = { ...normal, use_v2_feature_versioning: true };
const value = { type: 'unicode', string_value: 'blue', boolean_value: null, integer_value: null };

// The default, segment "beta", one identity override and an A/B test's system segment are on.
const onStates = {
  results: [
    { id: 21, feature: 3, enabled: true, feature_segment: null, identity: null, feature_state_value: value },
    { id: 22, feature: 3, enabled: true, feature_segment: 11, identity: null, feature_state_value: value },
    { id: 23, feature: 3, enabled: true, feature_segment: null, identity: 5, feature_state_value: value },
    { id: 25, feature: 3, enabled: true, feature_segment: 13, identity: null, feature_state_value: value },
  ],
  next: null,
};
const segmentLinks = {
  results: [
    { id: 11, segment: 40, segment_name: 'beta' },
    { id: 13, segment: 42, segment_name: 'experiment-3-rollout' },
  ],
  next: null,
};
const rollout = {
  enabled: true,
  rollout_percentage: 50,
  feature_state_value: { type: 'string', value: 'classic' },
  multivariate_feature_state_values: [{ multivariate_feature_option: 9, percentage_allocation: 50 }],
};
const experiment = (status: string, enabled = true) => ({ id: 3, feature: 3, name: 'One-page checkout', status, experiment_rollout: { ...rollout, enabled } });

const writes = (calls: Call[]) => calls.filter((c) => c.method !== 'GET').map((c) => `${c.method} ${c.path}`);

test('a refused segment write does not stop the kill switch turning off everything else', async () => {
  const calls = flagsmith((c) => (c.method === 'PUT' ? [500, { detail: 'database is locked' }] : undefined));
  const result = await killEverywhere(new FlagsmithClient(API, 'k'), normal, 3);
  assert.ok(writes(calls).includes('PATCH /environments/prodKey/featurestates/21/'), 'default still goes off');
  assert.ok(writes(calls).includes('PATCH /environments/prodKey/identities/5/featurestates/23/'), 'identity override still goes off');
  assert.equal(result.default, true);
  assert.equal(result.identities, 1);
  assert.equal(result.segments, 0, 'the refused override is not reported as off');
  assert.equal(result.problems?.length, 1);
  assert.match(result.problems![0], /segment beta: Flagsmith answered 500 \(.*database is locked/);
});

test('a refused new version in a versioned environment still turns off identity overrides', async () => {
  const calls = flagsmith((c) => (c.method === 'POST' && c.path.includes('/versions/') ? [400, { feature_states_to_update: ['Invalid'] }] : undefined));
  const result = await killEverywhere(new FlagsmithClient(API, 'k'), versioned, 3);
  assert.ok(writes(calls).includes('PATCH /environments/prodKey/identities/5/featurestates/23/'));
  assert.equal(result.default, false);
  assert.equal(result.identities, 1);
  assert.match(result.problems![0], /new version.*400/);
});

test('the kill switch finds an A/B test from its system segment, even one started since the last refresh', async () => {
  // The experiments list does not show it yet; the flag's own overrides do.
  const calls = flagsmith((c) => (c.path === '/environments/prodKey/experiments/3/' ? [200, experiment('running')] : undefined));
  const result = await killEverywhere(new FlagsmithClient(API, 'k'), normal, 3);
  const w = writes(calls);
  assert.ok(!w.includes('PUT /features/featurestates/25/'), 'never writes the system segment directly');
  assert.ok(w.includes('PATCH /environments/prodKey/experiments/3/rollout/'));
  assert.ok(w.includes('POST /environments/prodKey/experiments/3/pause/'));
  const patch = calls.find((c) => c.path.endsWith('/rollout/'))!;
  assert.deepEqual(patch.body, { ...rollout, enabled: false }, 'keeps the split, only turns traffic off');
  assert.deepEqual(result.pausedExperiment, { id: 3, name: 'One-page checkout', paused: true, trafficOff: true });
  assert.deepEqual(result.problems, []);
});

test('the kill switch also pauses a running test whose traffic is already off', async () => {
  const states = { results: onStates.results.filter((s) => s.id !== 25), next: null };
  const calls = flagsmith((c) => {
    if (c.path.startsWith('/environments/prodKey/experiments/?')) {
      return [200, { results: [experiment('running', false)], next: null }];
    }
    return c.path === '/environments/prodKey/experiments/3/' ? [200, experiment('running', false)] : undefined;
  }, states);
  const result = await killEverywhere(new FlagsmithClient(API, 'k'), normal, 3);
  assert.ok(writes(calls).includes('POST /environments/prodKey/experiments/3/pause/'));
  assert.ok(!writes(calls).some((w) => w.endsWith('/rollout/')));
  assert.deepEqual(result.pausedExperiment, { id: 3, name: 'One-page checkout', paused: true, trafficOff: false });
});

test('with Experimentation switched off the kill switch still turns everything else off', async () => {
  const states = { results: onStates.results.filter((s) => s.id !== 25), next: null };
  flagsmith((c) => (c.path.startsWith('/environments/prodKey/experiments/') ? [403, { detail: 'Experimentation is not enabled' }] : undefined), states);
  const result = await killEverywhere(new FlagsmithClient(API, 'k'), normal, 3);
  assert.equal(result.default, true);
  assert.equal(result.segments, 1);
  assert.equal(result.pausedExperiment, undefined);
  assert.deepEqual(result.problems, []);
});

test('a refused pause still takes the test\'s traffic away, and says what failed', async () => {
  flagsmith((c) => {
    if (c.path === '/environments/prodKey/experiments/3/') {
      return [200, experiment('running')];
    }
    return c.path.endsWith('/pause/') ? [400, { detail: 'cannot pause' }] : undefined;
  });
  const result = await killEverywhere(new FlagsmithClient(API, 'k'), normal, 3);
  assert.deepEqual(result.pausedExperiment, { id: 3, name: 'One-page checkout', paused: false, trafficOff: true });
  assert.match(result.problems!.join(), /pausing A\/B test "One-page checkout": Flagsmith answered 400/);
});

// What a kill switch with an A/B test leaves behind.
const plan: KillResult = {
  default: false,
  segments: 1,
  identities: 0,
  segmentIds: [40],
  segmentNames: ['beta'],
  identityIds: [],
  pausedExperiment: { id: 3, name: 'One-page checkout', paused: true, trafficOff: true },
};
const offStates = {
  results: [
    { id: 31, feature: 3, enabled: false, feature_segment: null, identity: null, feature_state_value: value },
    { id: 32, feature: 3, enabled: false, feature_segment: 11, identity: null, feature_state_value: value },
    { id: 35, feature: 3, enabled: false, feature_segment: 13, identity: null, feature_state_value: value },
  ],
  next: null,
};

test('restore resumes the test and gives it its traffic back', async () => {
  const calls = flagsmith((c) => (c.path === '/environments/prodKey/experiments/3/' ? [200, experiment('paused', false)] : undefined), offStates);
  const result = await restoreEverywhere(new FlagsmithClient(API, 'k'), normal, 3, plan);
  const w = writes(calls);
  assert.ok(w.includes('PUT /features/featurestates/32/'));
  assert.ok(!w.includes('PUT /features/featurestates/35/'), 'the system segment is left to the experiment API');
  assert.ok(!w.includes('PATCH /environments/prodKey/featurestates/31/'), 'the default was off before, stays off');
  assert.ok(w.includes('PATCH /environments/prodKey/experiments/3/rollout/'));
  assert.ok(w.includes('POST /environments/prodKey/experiments/3/start/'));
  assert.deepEqual(result.pausedExperiment, { id: 3, name: 'One-page checkout', paused: true, trafficOff: true });
  assert.equal(result.retry, false);
});

test('restore leaves a test that someone already resumed, without an error', async () => {
  const calls = flagsmith((c) => (c.path === '/environments/prodKey/experiments/3/' ? [200, experiment('running', true)] : undefined), offStates);
  const result = await restoreEverywhere(new FlagsmithClient(API, 'k'), normal, 3, plan);
  assert.ok(!writes(calls).some((w) => w.includes('/experiments/')), 'no experiment writes');
  assert.deepEqual(result.problems, []);
  assert.equal(result.segments, 1, 'the segment override still comes back');
});

test('restore leaves a test that was completed since, says so, and does not keep retrying', async () => {
  const calls = flagsmith((c) => (c.path === '/environments/prodKey/experiments/3/' ? [200, experiment('completed', false)] : undefined), offStates);
  const result = await restoreEverywhere(new FlagsmithClient(API, 'k'), normal, 3, plan);
  assert.ok(!writes(calls).some((w) => w.includes('/experiments/')));
  assert.match(result.problems!.join(), /was completed after the kill switch paused it/);
  assert.equal(result.retry, false);
  assert.equal(result.segments, 1);
});

test('restore copes with a test that was deleted since', async () => {
  flagsmith((c) => (c.path === '/environments/prodKey/experiments/3/' ? [404, { detail: 'Not found.' }] : undefined), offStates);
  const result = await restoreEverywhere(new FlagsmithClient(API, 'k'), normal, 3, plan);
  assert.match(result.problems!.join(), /could not be read.*404/);
  assert.equal(result.retry, false, 'a deleted test will not come back, so the plan can go');
});

test('restore keeps the plan for another try when a write fails for a reason that may pass', async () => {
  flagsmith((c) => {
    if (c.path === '/environments/prodKey/experiments/3/') {
      return [200, experiment('paused', false)];
    }
    return c.path.endsWith('/start/') ? [503, { detail: 'busy' }] : undefined;
  }, offStates);
  const result = await restoreEverywhere(new FlagsmithClient(API, 'k'), normal, 3, plan);
  assert.equal(result.retry, true);
  assert.match(result.problems!.join(), /resuming A\/B test/);
});

test('restore skips an override that was deleted since the kill switch', async () => {
  const noBeta = { results: offStates.results.filter((s) => s.id !== 32), next: null };
  const calls = flagsmith((c) => (c.path === '/environments/prodKey/experiments/3/' ? [200, experiment('paused', false)] : undefined), noBeta);
  const result = await restoreEverywhere(new FlagsmithClient(API, 'k'), normal, 3, plan);
  assert.ok(!writes(calls).some((w) => w.startsWith('PUT /features/featurestates/')));
  assert.equal(result.segments, 0);
  assert.deepEqual(result.problems, []);
});

test('traits keep leading zeros as text, other numbers become numbers', () => {
  const spec = parseUserSpec('u1 zip=01234 code=007 age=0 score=-3.5 n=42 vip=true')!;
  assert.deepEqual(
    spec.traits.map((t) => [t.trait_key, t.trait_value]),
    [['zip', '01234'], ['code', '007'], ['age', 0], ['score', -3.5], ['n', 42], ['vip', true]],
  );
});
