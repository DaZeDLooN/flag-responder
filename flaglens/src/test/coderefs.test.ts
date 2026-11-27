import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { toHttpsRepoUrl } from '../gitUrl';

test('normalises git remotes to https repository URLs', () => {
  assert.equal(toHttpsRepoUrl('git@github.com:lionel/flaglens.git'), 'https://github.com/lionel/flaglens');
  assert.equal(toHttpsRepoUrl('https://github.com/lionel/flaglens.git'), 'https://github.com/lionel/flaglens');
  assert.equal(toHttpsRepoUrl('https://user@gitlab.example.com/team/app'), 'https://gitlab.example.com/team/app');
  assert.equal(toHttpsRepoUrl('ssh://git@gitlab.com/group/sub/app.git'), 'https://gitlab.com/group/sub/app');
});
