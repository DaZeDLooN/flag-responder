import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { codeSpan, escapeMarkdown, safeHttpUrl } from '../markdown';

test('escaped text cannot form a command link', () => {
  const hostile = 'Click [here](command:flaglens.toggle?%5B%5D) now';
  const out = escapeMarkdown(hostile);
  assert.ok(!/(^|[^\\])\[/.test(out), 'every [ is escaped');
  assert.ok(!/(^|[^\\])\(/.test(out), 'every ( is escaped');
});

test('escaped text cannot add theme icons, table cells or new lines', () => {
  const out = escapeMarkdown('$(flame) a | b\nnext');
  assert.ok(out.startsWith('\\$\\(flame\\)'));
  assert.ok(out.includes('\\|'));
  assert.ok(!out.includes('\n'));
});

test('code spans cannot be closed early', () => {
  assert.equal(codeSpan('a`[x](command:y)`b'), "`a'[x](command:y)'b`");
  assert.equal(codeSpan('left|right', true), '`left\\|right`');
  assert.equal(codeSpan('left|right'), '`left|right`');
});

test('only http(s) URLs become links, with parentheses encoded', () => {
  assert.equal(safeHttpUrl('command:flaglens.toggle'), undefined);
  assert.equal(safeHttpUrl('javascript:alert(1)'), undefined);
  assert.equal(safeHttpUrl('not a url'), undefined);
  assert.equal(
    safeHttpUrl('https://grafana.example/d/x)[evil](command:flaglens.toggle'),
    'https://grafana.example/d/x%29[evil]%28command:flaglens.toggle',
  );
});
