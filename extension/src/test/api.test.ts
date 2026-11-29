// FlagsmithClient against a scripted fetch. The request shapes asserted here were verified
// against a live Flagsmith 2.295.2, with and without v2 feature versioning.
import { afterEach, test } from 'node:test';
import * as assert from 'node:assert/strict';
import { Environment, FlagsmithClient } from '../api';

interface Call {
  method: string;
  url: string;
  auth: string;
  body?: unknown;
}

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

/** Installs a fake fetch; `route` returns [status, body] for each call. */
function script(route: (c: Call) => [number, unknown]): Call[] {
  const calls: Call[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const call: Call = {
      method: init?.method ?? 'GET',
      url: String(input),
      auth: String((init?.headers as Record<string, string>)?.Authorization ?? ''),
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    };
    calls.push(call);
    const [status, body] = route(call);
    return new Response(status === 204 ? null : JSON.stringify(body), { status });
  }) as typeof fetch;
  return calls;
}

const API = 'http://flagsmith.test/api/v1';
const normal: Environment = { id: 7, name: 'Production', api_key: 'prodKey', project: 1 };
const versioned: Environment = { ...normal, use_v2_feature_versioning: true };
const value = { type: 'unicode', string_value: 'blue', boolean_value: null, integer_value: null };

// The default, a segment override and an identity override are on; another segment override is off.
const allStates = {
  results: [
    { id: 21, feature: 3, enabled: true, feature_segment: null, identity: null, feature_state_value: value },
    { id: 22, feature: 3, enabled: true, feature_segment: 11, identity: null, feature_state_value: value },
    { id: 23, feature: 3, enabled: true, feature_segment: null, identity: 5, feature_state_value: value },
    { id: 24, feature: 3, enabled: false, feature_segment: 12, identity: null, feature_state_value: value },
  ],
  next: null,
};

test('falls back from Api-Key to Token once, then keeps the scheme that worked', async () => {
  const calls = script((c) => (c.auth.startsWith('Api-Key') ? [401, {}] : [200, []]));
  const client = new FlagsmithClient(API, 'secret');
  await client.listProjects();
  await client.listProjects();
  assert.deepEqual(
    calls.map((c) => c.auth),
    ['Api-Key secret', 'Token secret', 'Token secret'],
  );
});

test('follows paginated next links', async () => {
  const calls = script((c) =>
    c.url.includes('page=2')
      ? [200, { results: [{ id: 2, name: 'b' }], next: null }]
      : [200, { results: [{ id: 1, name: 'a' }], next: `${API}/projects/?page=2` }],
  );
  const projects = await new FlagsmithClient(API, 'k').listProjects();
  assert.deepEqual(
    projects.map((p) => p.id),
    [1, 2],
  );
  assert.equal(calls.length, 2);
});

test('override counts treat null as zero', async () => {
  script(() => [
    200,
    { results: [{ id: 3, num_segment_overrides: 2, num_identity_overrides: null }], next: null },
  ]);
  const counts = await new FlagsmithClient(API, 'k').listOverrideCounts(1, 7);
  assert.deepEqual(counts.get(3), { segments: 2, identities: 0 });
});

test('setEnabled patches the default in a normal environment', async () => {
  const calls = script(() => [200, {}]);
  await new FlagsmithClient(API, 'k').setEnabled(
    normal,
    { id: 21, feature: 3, enabled: false, feature_state_value: 'blue' },
    true,
  );
  assert.equal(calls[0].method, 'PATCH');
  assert.equal(calls[0].url, `${API}/environments/prodKey/featurestates/21/`);
  assert.deepEqual(calls[0].body, { enabled: true });
});

test('setEnabled publishes a new version in a versioned environment', async () => {
  const calls = script(() => [201, {}]);
  await new FlagsmithClient(API, 'k').setEnabled(
    versioned,
    { id: 21, feature: 3, enabled: false, feature_state_value: 'blue' },
    true,
  );
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[0].url, `${API}/environments/7/features/3/versions/`);
  assert.deepEqual(calls[0].body, {
    publish_immediately: true,
    feature_states_to_update: [
      { feature_segment: null, enabled: true, feature_state_value: { type: 'unicode', string_value: 'blue' } },
    ],
  });
});

const links = { results: [{ id: 11, segment: 40, segment_name: 'beta' }, { id: 12, segment: 41, segment_name: 'staff' }], next: null };

test('kill switch in a normal environment turns off the default and every override that is on', async () => {
  const calls = script((c) => {
    if (c.url.includes('/feature-segments/')) {
      return [200, links];
    }
    return c.method === 'GET' ? [200, allStates] : [200, {}];
  });
  const result = await new FlagsmithClient(API, 'k').turnOffEverywhere(normal, 3);
  const writes = calls.filter((c) => c.method !== 'GET');
  assert.deepEqual(
    writes.map((c) => `${c.method} ${c.url.replace(API, '')}`),
    [
      'PATCH /environments/prodKey/featurestates/21/',
      'PUT /features/featurestates/22/',
      'PATCH /environments/prodKey/identities/5/featurestates/23/',
    ],
  );
  assert.deepEqual(writes[1].body, {
    enabled: false,
    feature: 3,
    environment: 7,
    feature_segment: 11,
    feature_state_value: value,
  });
  assert.deepEqual(result, {
    default: true,
    segments: 1,
    identities: 1,
    segmentIds: [40],
    segmentNames: ['beta'],
    identityIds: [5],
    problems: [],
    testSegments: [],
  });
});

test('kill switch in a versioned environment publishes one version, then patches identities', async () => {
  const calls = script((c) => {
    if (c.url.includes('/feature-segments/')) {
      return [200, { results: [{ id: 11, segment: 40, segment_name: 'beta' }], next: null }];
    }
    return c.method === 'GET' ? [200, allStates] : [201, {}];
  });
  const result = await new FlagsmithClient(API, 'k').turnOffEverywhere(versioned, 3);
  const writes = calls.filter((c) => c.method !== 'GET');
  assert.equal(writes.length, 2);
  assert.equal(writes[0].url, `${API}/environments/7/features/3/versions/`);
  assert.deepEqual(writes[0].body, {
    publish_immediately: true,
    feature_states_to_update: [
      { feature_segment: null, enabled: false, feature_state_value: value },
      { feature_segment: { segment: 40 }, enabled: false, feature_state_value: value },
    ],
  });
  assert.equal(writes[1].url, `${API}/environments/prodKey/identities/5/featurestates/23/`);
  assert.deepEqual(result, {
    default: true,
    segments: 1,
    identities: 1,
    segmentIds: [40],
    segmentNames: ['beta'],
    identityIds: [5],
    problems: [],
    testSegments: [],
  });
});

test('kill switch writes nothing when everything is already off', async () => {
  const off = { results: allStates.results.map((s) => ({ ...s, enabled: false })), next: null };
  const calls = script(() => [200, off]);
  const result = await new FlagsmithClient(API, 'k').turnOffEverywhere(normal, 3);
  assert.equal(calls.filter((c) => c.method !== 'GET').length, 0);
  assert.deepEqual(result, { default: false, segments: 0, identities: 0, segmentIds: [], segmentNames: [], identityIds: [], problems: [], testSegments: [] });
});

// After a kill switch: everything is off, plus an override for another segment that was always off.
const afterKill = { results: allStates.results.map((s) => ({ ...s, enabled: false })), next: null };
const plan = { default: true, segments: 1, identities: 1, segmentIds: [40], segmentNames: ['beta'], identityIds: [5] };

test('restore in a normal environment turns back on only what the kill switch turned off', async () => {
  const calls = script((c) => {
    if (c.url.includes('/feature-segments/')) {
      return [200, links];
    }
    return c.method === 'GET' ? [200, afterKill] : [200, {}];
  });
  const result = await new FlagsmithClient(API, 'k').restore(normal, 3, plan);
  const writes = calls.filter((c) => c.method !== 'GET');
  assert.deepEqual(
    writes.map((c) => `${c.method} ${c.url.replace(API, '')}`),
    [
      'PATCH /environments/prodKey/featurestates/21/',
      'PUT /features/featurestates/22/',
      'PATCH /environments/prodKey/identities/5/featurestates/23/',
    ],
  );
  assert.ok(writes.every((c) => (c.body as { enabled: boolean }).enabled === true));
  assert.deepEqual(result.segmentNames, ['beta'], 'the staff override (segment 41) was never on, so it stays off');
});

test('restore in a versioned environment finds overrides by segment, not by state id', async () => {
  // A new version gives every state a new id; the segment link is what identifies the override.
  const renumbered = { results: afterKill.results.map((s) => ({ ...s, id: s.id + 100, feature_segment: s.feature_segment ? Number(s.feature_segment) + 100 : null })), next: null };
  const calls = script((c) => {
    if (c.url.includes('/feature-segments/')) {
      return [200, { results: [{ id: 111, segment: 40, segment_name: 'beta' }, { id: 112, segment: 41, segment_name: 'staff' }], next: null }];
    }
    return c.method === 'GET' ? [200, renumbered] : [201, {}];
  });
  await new FlagsmithClient(API, 'k').restore(versioned, 3, plan);
  const writes = calls.filter((c) => c.method !== 'GET');
  assert.deepEqual(writes[0].body, {
    publish_immediately: true,
    feature_states_to_update: [
      { feature_segment: null, enabled: true, feature_state_value: value },
      { feature_segment: { segment: 40 }, enabled: true, feature_state_value: value },
    ],
  });
  assert.equal(writes[1].url, `${API}/environments/prodKey/identities/5/featurestates/123/`);
});

test('restore leaves the default alone when the kill switch did not touch it', async () => {
  const calls = script((c) => {
    if (c.url.includes('/feature-segments/')) {
      return [200, links];
    }
    return c.method === 'GET' ? [200, afterKill] : [200, {}];
  });
  await new FlagsmithClient(API, 'k').restore(normal, 3, { ...plan, default: false, identities: 0, identityIds: [] });
  const writes = calls.filter((c) => c.method !== 'GET');
  assert.deepEqual(writes.map((c) => `${c.method} ${c.url.replace(API, '')}`), ['PUT /features/featurestates/22/']);
});

test('the kill switch leaves an A/B test override to the experiment API (Flagsmith answers 409 to direct writes)', async () => {
  const withTest = {
    results: [...allStates.results, { id: 25, feature: 3, enabled: true, feature_segment: 13, identity: null, feature_state_value: value }],
    next: null,
  };
  const calls = script((c) => {
    if (c.url.includes('/feature-segments/')) {
      return [200, { results: [...links.results, { id: 13, segment: 42, segment_name: 'experiment-3-rollout' }], next: null }];
    }
    return c.method === 'GET' ? [200, withTest] : [200, {}];
  });
  const result = await new FlagsmithClient(API, 'k').turnOffEverywhere(normal, 3);
  const writes = calls.filter((c) => c.method !== 'GET').map((c) => c.url.replace(API, ''));
  assert.ok(!writes.includes('/features/featurestates/25/'), 'never writes the experiment override');
  assert.deepEqual(result.segmentNames, ['beta']);
});
