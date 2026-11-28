import { strict as assert } from 'node:assert';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { scanDirectory } from '../cli';
import { repoRelative } from '../gitInfo';
import { buildReport } from '../report';

const env = { id: 2, name: 'Production', api_key: 'prod', project: 1 };
const data = {
  features: [
    { id: 1, name: 'new_checkout', tags: [] },
    { id: 2, name: 'legacy_cart', tags: [9] },
    { id: 3, name: 'old_theme', tags: [] },
  ],
  tags: [{ id: 9, label: 'stale', type: 'NONE' }],
  environments: [env],
  states: new Map([['prod', new Map([[1, { id: 10, feature: 1, enabled: true, feature_state_value: null }]])]]),
  health: [
    { id: 1, created_at: '2026-11-28T07:00:00Z', environment: 2, feature: 1, provider_name: 'Webhook', type: 'UNHEALTHY' as const, reason: { text_blocks: [{ text: 'errors up' }] } },
  ],
};

test('classifies missing, stale, unhealthy and unreferenced flags', () => {
  const usages = new Map([
    ['new_checkout', [{ file: 'a.ts', line: 3, strong: true }]],
    ['new_chekout', [{ file: 'a.ts', line: 9, strong: true }]],
    ['legacy_cart', [{ file: 'b.ts', line: 1, strong: true }]],
  ]);
  const kinds = buildReport(usages, data).map((f) => `${f.kind}:${f.key}`).sort();
  assert.deepEqual(kinds, ['missing:new_chekout', 'stale:legacy_cart', 'unhealthy:new_checkout', 'unreferenced:old_theme']);
  const missing = buildReport(usages, data).find((f) => f.kind === 'missing')!;
  assert.match(missing.message, /Did you mean "new_checkout"/);
});

test('a later healthy event clears an unhealthy one', () => {
  const healed = { ...data, health: [...data.health, { ...data.health[0], id: 2, created_at: '2026-11-28T08:00:00Z', type: 'HEALTHY' as const }] };
  const usages = new Map([['new_checkout', [{ file: 'a.ts', line: 3, strong: true }]]]);
  assert.equal(buildReport(usages, healed).filter((f) => f.kind === 'unhealthy').length, 0);
});

test('scans a directory tree and skips node_modules', () => {
  const dir = mkdtempSync(join(tmpdir(), 'flaglens-'));
  mkdirSync(join(dir, 'src'));
  mkdirSync(join(dir, 'node_modules'));
  writeFileSync(join(dir, 'src', 'app.ts'), "const x = 1;\nif (flags.isFeatureEnabled('dark_mode')) {}\n");
  writeFileSync(join(dir, 'node_modules', 'dep.js'), "flags.isFeatureEnabled('ignored')");
  const usages = scanDirectory(dir);
  assert.deepEqual([...usages.keys()], ['dark_mode']);
  assert.equal(usages.get('dark_mode')![0].line, 2);
  assert.equal(usages.get('dark_mode')![0].file, 'src/app.ts');
});

test('paths are made relative to the repository root', () => {
  assert.equal(repoRelative('/repo', '/repo/demo-app/src/a.ts'), 'demo-app/src/a.ts');
  assert.equal(repoRelative('/repo', '/elsewhere/a.ts'), undefined);
});
