import { expect, test } from '@jest/globals';
import { reviewPhoto } from '../photo-review';

const line = (original: string, translation: string) => ({
  original, translation, romanized: '', box: { x: 0, y: 0, w: 1, h: 0.1 },
});

test('reject missing and partial results in every language', () => {
  expect(reviewPhoto([], '', 'vi', 'en')).toBeNull();
  expect(reviewPhoto([line('出口', 'Exit'), line('入口', '')], '', 'ja', 'en')).toBeNull();
  expect(reviewPhoto([line('Discussion Read E ' + 'AB CD XY '.repeat(28), 'Discussion Read E')], '', 'en', 'en')).toBeNull();
  expect(reviewPhoto([line('ମୋ ଗାଁରେ ଗୋଟିଏ ଘର ଅଛି', 'ମୋ ଗାଁରେ ଗୋଟିଏ ଘର ଅଛି')], '', 'or', 'en')).toBeNull();
});

test('reject invented descriptions, preserve real signs, numbers and same-language text', () => {
  expect(reviewPhoto([line('abc', 'Random characters and symbols')], '', 'en', 'vi')).toBeNull();
  expect(reviewPhoto([line('No parking', 'No parking')], '', 'en', 'en')).toBe('No parking');
  expect(reviewPhoto([line('12.50', '12.50')], '', 'hi', 'en')).toBe('12.50');
  expect(reviewPhoto([line('出口', 'Exit')], 'Exit here.', 'ja', 'en')).toBe('Exit');
});

test('return the full readable passage in order without losing scripts', () => {
  expect(reviewPhoto([line('ଏକ ଗାଁରେ', 'In a village'), line('ଜଣେ ବୃଦ୍ଧ ଥିଲେ', 'lived an old man.')],
    'A story.', 'or', 'en')).toBe('In a village lived an old man.');
  expect(reviewPhoto([line('Xin chào', 'नमस्ते')], '', 'vi', 'hi')).toBe('नमस्ते');
});
