import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { alertName, alertRuleYaml } from '../alertRule';

test('alert names are valid Prometheus identifiers', () => {
  assert.equal(alertName('new_checkout'), 'NewCheckoutUnhealthy');
  assert.equal(alertName('dark-mode.v2'), 'DarkModeV2Unhealthy');
  assert.equal(alertName('2fa_login'), 'Flag2faLoginUnhealthy');
  assert.equal(alertName('__'), 'FlagUnhealthy');
});

test('the rule carries the labels Flagsmith Feature Health matches on, with the exact environment name', () => {
  const yaml = alertRuleYaml({
    flag: 'new_checkout',
    environment: 'Production',
    webhookUrl: 'http://localhost:8000/api/v1/feature-health/abc/def',
  });
  assert.match(yaml, /^ {10}flagsmith_feature: "new_checkout"$/m);
  assert.match(yaml, /^ {10}flagsmith_environment: "Production"$/m);
  assert.match(yaml, /^ {6}- url: "http:\/\/localhost:8000\/api\/v1\/feature-health\/abc\/def"$/m);
  assert.match(yaml, /^ {8}send_resolved: true$/m);
  assert.match(yaml, /^ {8}- flagsmith_feature="new_checkout"$/m);
  assert.match(yaml, /^ {6}- alert: NewCheckoutUnhealthy$/m);
  assert.equal(yaml.split('\n---\n').length, 2, 'one document for Prometheus, one for Alertmanager');
});

test('quotes are escaped so odd names cannot break the YAML', () => {
  const yaml = alertRuleYaml({ flag: 'a"b', environment: 'Prod "EU"', webhookUrl: 'http://x/y' });
  assert.match(yaml, /flagsmith_feature: "a\\"b"/);
  assert.match(yaml, /flagsmith_environment: "Prod \\"EU\\""/);
});
