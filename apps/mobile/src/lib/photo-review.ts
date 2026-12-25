import type { SignLine } from './api';

const failure = /^(?:(?:this|it) is |the (?:image|text) (?:contains |is ))?(?:unreadable text(?: with jumbled characters)?|random characters and symbols|jumbled characters|miscellaneous text symbols|text fragment|unreadable)[.!]?$/i;
const normalize = (text: string) => text.trim().replace(/\s+/g, ' ').toLowerCase();

export function reviewPhoto(lines: SignLine[], gist: string, source: string, target: string): string | null {
  if (!lines.length || lines.some(line => !line.translation.trim())) return null;
  const original = normalize(lines.map(line => line.original).join(' '));
  const passage = lines.map(line => line.translation.trim()).join(' ');
  const translated = normalize(passage);
  if (!original || failure.test(normalize(gist))) return null;
  if (lines.some(line => failure.test(normalize(line.translation)) &&
      normalize(line.original) !== normalize(line.translation))) return null;
  // Reject a copied heading when the rest of the page is missing.
  if (original.length >= 80 && translated.length * 5 < original.length && original.startsWith(translated)) return null;
  if (source !== target && original === translated && original.length >= 14 &&
      /[^\d\s.,:/%()+-]/.test(original)) return null;
  return passage;
}
