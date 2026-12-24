import { expect, test } from '@jest/globals';
import { RecentTranslations } from '../recent-translations';

const answer = { detected: 'en', translation: 'Bonjour', romanized: '', sourceRomanized: '', alternatives: [] };

test('exact phrases expire, preserve direction, and evict the least recently used', () => {
  const cache = new RecentTranslations();
  const phrases = Array.from({ length: 32 }, (_, i) => 'Hello' + String.fromCharCode(65 + i));
  for (const phrase of phrases) cache.save(phrase, null, 'fr', answer, 0);
  expect(cache.find(phrases[0], 'en', 'fr', 1)).toBeUndefined();
  expect(cache.find(phrases[0], null, 'es', 1)).toBeUndefined();
  expect(cache.find(phrases[0].toLowerCase(), null, 'fr', 1)).toBeUndefined();
  expect(cache.find(phrases[0], null, 'fr', 1)).toEqual(answer);
  cache.save('Another', null, 'fr', answer, 2);
  expect(cache.find(phrases[1], null, 'fr', 3)).toBeUndefined();
  expect(cache.find(phrases[0], null, 'fr', 3)).toEqual(answer);
  expect(cache.find(phrases[0], null, 'fr', 600_000)).toBeUndefined();
});

test('sensitive, oversized and offline results are skipped', () => {
  const cache = new RecentTranslations();
  for (const phrase of ['user@example.org', '９８７６５４３２１', 'a'.repeat(161)]) {
    cache.save(phrase, null, 'fr', answer);
    expect(cache.find(phrase, null, 'fr')).toBeUndefined();
  }
  for (const value of [{ ...answer, offline: true }, { ...answer, translation: 'a'.repeat(1025) }, { ...answer, alternatives: ['name@example.org'] }]) {
    cache.save('Hello', null, 'fr', value);
    expect(cache.find('Hello', null, 'fr')).toBeUndefined();
  }
});

test('memory pressure discards recent results', () => {
  const cache = new RecentTranslations();
  cache.save('Hello', null, 'fr', answer);
  cache.clear();
  expect(cache.find('Hello', null, 'fr')).toBeUndefined();
});
