import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

test('the offline table contains only approved canonical phrases across eight languages', () => {
  const read = path => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
  const glossary = read('../../../services/api/src/glossary.json');
  const terms = read('../src/lib/travel-terms.json');
  assert.equal(terms.length, 8);
  for (const row of terms) assert.equal(Object.keys(row).length, 8);
  assert.deepEqual(terms, Object.values(glossary).map(row =>
    Object.fromEntries(Object.entries(row).map(([lang, variants]) => [lang, variants[0]]))));
});
