import type { TextTranslation } from './api';
import catalogue from './travel-terms.json';

type Language = keyof typeof catalogue[number];

export function publicTerm(text: string, lang: string) {
  return catalogue.findIndex(row => Object.hasOwn(row, lang) && row[lang as Language] === text);
}

// Aliases are hints for the model, never interchangeable translations.
export function publicTranslation(text: string, from: string | null, to: string): TextTranslation | undefined {
  if (!from || from === to) return;
  const row = catalogue[publicTerm(text, from)];
  if (!row || !Object.hasOwn(row, to)) return;
  return { detected: from, translation: row[to as Language], romanized: '', sourceRomanized: '',
    alternatives: [], studioVoice: true, travelTerm: true };
}
