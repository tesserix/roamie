import assert from 'node:assert/strict';
import test from 'node:test';
import { checkReadiness, features } from './readiness.mjs';

function report() {
  return Object.values(features).flat().map(suite => ({
    name: '/project/src/lib/__tests__/' + suite + '.test.tsx',
    status: 'passed',
    assertionResults: [{ status: 'passed' }],
  }));
}

test('every feature needs distinct passing suites even when Jest exits successfully', () => {
  const results = report();
  assert.equal(checkReadiness(results).reduce((n, row) => n + row.passed, 0), results.length);
  assert.throws(() => checkReadiness([]), /missing/i);
  assert.throws(() => checkReadiness(results.filter(r => !r.name.endsWith('/wallet.test.tsx'))), /wallet/);
  assert.throws(() => checkReadiness([...results, results[0]]), /duplicate/i);
});

test('empty, skipped, todo and failing cases block readiness', () => {
  for (const status of ['pending', 'todo', 'failed', 'disabled', null]) {
    const results = report();
    if (status) results[0].assertionResults.push({ status });
    else results[0].assertionResults = [];
    assert.throws(() => checkReadiness(results), /incomplete/i);
  }
});
