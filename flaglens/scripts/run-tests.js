// Runs every compiled unit test with node:test. It lists the files itself because
// Node 20 and earlier do not expand glob patterns passed to --test.
const { readdirSync } = require('node:fs');
const { join } = require('node:path');
const { spawnSync } = require('node:child_process');

const dir = join(__dirname, '..', 'out', 'test');
const files = readdirSync(dir)
  .filter((f) => f.endsWith('.test.js'))
  .map((f) => join(dir, f));
if (!files.length) {
  console.error(`No compiled tests in ${dir}. Run "npm run compile" first.`);
  process.exit(1);
}
const result = spawnSync(process.execPath, ['--test', ...files], { stdio: 'inherit' });
process.exit(result.status ?? 1);
