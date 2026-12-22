import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

test('both Docker contexts exclude environment and Apple signing files', () => {
  for (const path of ['.dockerignore', 'services/travel-mcp/.dockerignore']) {
    const patterns = readFileSync(new URL('../../' + path, import.meta.url), 'utf8').split('\n');
    for (const pattern of ['**/.env', '**/.env.*', '**/*.p8', '**/*.p12', '**/*.mobileprovision']) {
      assert.ok(patterns.includes(pattern), `${path} must exclude ${pattern}`);
    }
  }
});

test('production Lambda omits media tools and tests its runtime separately', () => {
  const file = readFileSync(new URL('../../docker/aws.Dockerfile', import.meta.url), 'utf8');
  const workflow = readFileSync(new URL('../../.github/workflows/aws-production.yml', import.meta.url), 'utf8');
  assert.match(file, /AS production\b/);
  assert.match(file, /FROM production AS production-smoke/);
  assert.match(workflow, /for target in production-smoke production/);
  assert.match(workflow, /API_IMAGE=roamie:production-smoke/);
  assert.match(workflow, /docker tag roamie:production /);
});
