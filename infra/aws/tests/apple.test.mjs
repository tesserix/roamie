import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

test('development API gets the Apple provider flag from the Cognito contract', () => {
  const source = readFileSync(new URL('../sst.config.ts', import.meta.url), 'utf8');
  const paths = source.split('const identity =')[1].split('.map(async path')[0];
  assert.ok(paths.includes('"apple-enabled"'), 'read the Apple status from SSM');
  assert.ok(source.includes('COGNITO_APPLE_ENABLED: identity["apple-enabled"]'), 'pass the flag to the API');
});
