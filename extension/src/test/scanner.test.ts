import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { closestKey, scanText } from '../scanner';

const keys = (text: string) => scanText(text).map((r) => r.key);

test('finds JS, Node, Python and React call shapes', () => {
  const src = `
    if (flagsmith.hasFeature('new_checkout')) {}
    const v = flagsmith.getValue("banner_text");
    flags.isFeatureEnabled(\`dark_mode\`);
    flags.get_feature_value("pricing_v2")
    if flags.is_feature_enabled('ai_search'):
    const { a, b } = useFlags(['promo_bar', "beta-api"]);
  `;
  assert.deepEqual(keys(src), ['new_checkout', 'banner_text', 'dark_mode', 'pricing_v2', 'ai_search', 'promo_bar', 'beta-api']);
});

test('offsets point exactly at the key', () => {
  const src = `x.hasFeature( 'abc_def' )`;
  const [ref] = scanText(src);
  assert.equal(src.slice(ref.start, ref.end), 'abc_def');
});

test('ignores unrelated getValue calls', () => {
  assert.deepEqual(keys(`map.getValue('not_a_flag')`), []);
});

test('marks generic flags.getValue as weak', () => {
  const [ref] = scanText(`flags.getValue('maybe')`);
  assert.equal(ref.strong, false);
});

test('supports user patterns with one capture group', () => {
  const refs = scanText(`if (isOn("team_flag")) {}`, [/isOn\(["']([\w-]+)["']\)/g]);
  assert.deepEqual(refs.map((r) => r.key), ['team_flag']);
});

test('suggests the closest existing key for typos', () => {
  assert.equal(closestKey('new_chekout', ['new_checkout', 'dark_mode']), 'new_checkout');
  assert.equal(closestKey('totally_different', ['new_checkout', 'dark_mode']), undefined);
});

test('calls in comments count as references but are never reported as bugs', () => {
  const strength = (text: string) => scanText(text).map((r) => [r.key, r.strong]);
  assert.deepEqual(strength('// flags.isFeatureEnabled("old_flag")\nflags.isFeatureEnabled("live")'), [['old_flag', false], ['live', true]]);
  assert.deepEqual(strength('x = 1  # flags.is_feature_enabled("old")'), [['old', false]]);
  assert.deepEqual(strength('/*\n isFeatureEnabled("old")\n*/\nisFeatureEnabled("live")'), [['old', false], ['live', true]]);
  assert.deepEqual(strength('/**\n * @example isFeatureEnabled("doc_flag")\n */'), [['doc_flag', false]]);
  // Comment markers inside strings are not comments.
  assert.deepEqual(strength('const g = "src/**/*.ts";\nflags.isFeatureEnabled("live")'), [['live', true]]);
  assert.deepEqual(strength('fetch("http://x/y"); const c = "#fff"; flags.isFeatureEnabled("live")'), [['live', true]]);
  assert.deepEqual(strength('/* x */ flags.isFeatureEnabled("live") // note'), [['live', true]]);
});
