import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { explainReason, parseUserSpec } from '../api';

test('reasons from Flagsmith evaluation read as plain words', () => {
  assert.equal(explainReason('TARGETING_MATCH; segment=internal_staff'), 'segment internal_staff');
  assert.equal(explainReason('DEFAULT'), 'the environment default');
  assert.equal(explainReason('IDENTITY_OVERRIDE'), 'an identity override for this user');
  assert.equal(explainReason('SPLIT; weight=50'), 'a 50% split');
  assert.equal(explainReason(undefined), 'the environment default');
});

test('a user spec is an id followed by key=value traits', () => {
  assert.deepEqual(parseUserSpec('priya@example.com plan=pro seats=5 beta=true'), {
    identifier: 'priya@example.com',
    traits: [
      { trait_key: 'plan', trait_value: 'pro' },
      { trait_key: 'seats', trait_value: 5 },
      { trait_key: 'beta', trait_value: true },
      { trait_key: 'email', trait_value: 'priya@example.com' },
    ],
  });
  assert.deepEqual(parseUserSpec('user-42'), { identifier: 'user-42', traits: [] });
  assert.deepEqual(parseUserSpec('a@b.com email=other@b.com')?.traits, [{ trait_key: 'email', trait_value: 'other@b.com' }]);
  assert.equal(parseUserSpec('plan=pro'), undefined);
  assert.equal(parseUserSpec('   '), undefined);
  assert.equal(parseUserSpec('user =oops'), undefined);
});

import { leadingVariant } from '../api';
import { describeLive } from '../incident';

test('the leading variant reads as lift and chance to win', () => {
  const results = {
    as_of: null,
    metrics: [
      {
        metric_id: 1,
        variants: { control: { n: 123, sum: 27 }, one_page: { n: 117, sum: 38 } },
        inference: { one_page: { lift: 0.4796, ci_low: -0.15, ci_high: 1.11, chance_to_win: 0.9324 } },
      },
    ],
  };
  assert.deepEqual(leadingVariant(results), { variant: 'one_page', text: 'one_page +48%, 93% chance to win' });
  assert.equal(leadingVariant(undefined), undefined);
  assert.equal(leadingVariant({ as_of: null, metrics: [] }), undefined);
});

test('an experiment rollout reads as an A/B test, not a segment', () => {
  assert.equal(
    describeLive({ default: false, segments: ['internal_staff', 'A/B test "One-page checkout"'], identities: 0 }),
    'segment internal_staff and A/B test "One-page checkout"',
  );
});
