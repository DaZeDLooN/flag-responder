import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { describeLive, incidentSummary, isLive, liveDetailFrom } from '../incident';
import { changeVsAlert, duration } from '../timing';

test('live detail counts the default, segments that are on, and identity overrides', () => {
  const live = liveDetailFrom(
    [
      { id: 1, feature: 3, enabled: true, feature_state_value: null, feature_segment: null, identity: null },
      { id: 2, feature: 3, enabled: true, feature_state_value: null, feature_segment: 11, identity: null },
      { id: 3, feature: 3, enabled: false, feature_state_value: null, feature_segment: 12, identity: null },
      { id: 4, feature: 3, enabled: true, feature_state_value: null, feature_segment: null, identity: { id: 9 } },
    ],
    [
      { id: 11, segment: 40, segment_name: 'beta_testers' },
      { id: 12, segment: 41, segment_name: 'staff' },
    ],
  );
  assert.deepEqual(live, { default: true, segments: ['beta_testers'], identities: 1 });
  assert.equal(describeLive(live), 'the default, segment beta_testers and 1 identity override');
  assert.equal(isLive(live), true);
});

test('a flag that is off by default but on for a segment is still live', () => {
  const live = { default: false, segments: ['staff'], identities: 0 };
  assert.equal(isLive(live), true);
  assert.equal(describeLive(live), 'segment staff');
  assert.equal(isLive({ default: false, segments: [], identities: 0 }), false);
});

test('change timing puts the flag change next to the alert', () => {
  assert.equal(duration(30_000), 'less than a minute');
  assert.equal(duration(4 * 60_000 + 5_000), '4 minutes');
  assert.equal(duration(60 * 60_000), '1 hour');
  assert.equal(changeVsAlert('2026-11-28T10:00:00Z', '2026-11-28T10:04:30Z'), '4 minutes before the alert');
  assert.equal(changeVsAlert('2026-11-28T10:06:00Z', '2026-11-28T10:04:00Z'), '2 minutes after the alert');
  assert.equal(changeVsAlert('2026-11-01T10:00:00Z', '2026-11-28T10:00:00Z'), undefined, 'too old to matter');
  assert.equal(changeVsAlert(undefined, '2026-11-28T10:00:00Z'), undefined);
});

test('incident summary is ready to paste, with permalinks where known', () => {
  const text = incidentSummary({
    flag: 'new_checkout',
    environment: 'Production',
    provider: 'Webhook',
    reason: 'Checkout error rate: 12.4%',
    alertAt: '2026-11-28T10:04:30Z',
    alertLinks: [{ title: 'Dashboard', url: 'https://grafana.example/d/1' }],
    live: { default: true, segments: ['staff'], identities: 0 },
    changeTiming: '4 minutes before the alert',
    references: [
      { path: 'demo-app/src/checkout.ts', line: 12, url: 'https://github.com/o/r/blob/abc/demo-app/src/checkout.ts#L12' },
      { path: 'other.ts', line: 3 },
    ],
    dashboardUrl: 'http://localhost:8000/project/2/environment/k/features?feature=1',
  });
  assert.match(text, /^\*\*Flag incident: `new_checkout` in Production\*\*/);
  assert.match(text, /- Alert from Webhook at 2026-11-28 10:04 UTC: Checkout error rate: 12\.4%/);
  assert.match(text, /- Still on in Production for the default and segment staff/);
  assert.match(text, /- Flag last changed in Production 4 minutes before the alert/);
  assert.match(text, /\[demo-app\/src\/checkout\.ts:12\]\(https:\/\/github\.com\/o\/r\/blob\/abc\/demo-app\/src\/checkout\.ts#L12\)/);
  assert.match(text, /  - other\.ts:3$/m);
});
