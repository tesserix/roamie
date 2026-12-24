import type { TextTranslation } from './api';

const CAPACITY = 32;
const TTL_MS = 10 * 60_000;
const PRIVATE = /[@\p{N}]/u;

function keyFor(text: string, from: string | null, to: string) {
  if (!text || text.length > 160 || PRIVATE.test(text)) return;
  const key = JSON.stringify([text, from, to]);
  return key.length <= 256 ? key : undefined;
}

// Owned by one Type screen. Bound serialized payloads as well as entry count.
export class RecentTranslations {
  private entries = new Map<string, { saved: number; json: string }>();

  clear() { this.entries.clear(); }

  find(text: string, from: string | null, to: string, now = Date.now()): TextTranslation | undefined {
    const key = keyFor(text, from, to);
    if (!key) return;
    const entry = this.entries.get(key);
    if (!entry) return;
    this.entries.delete(key);
    if (now < entry.saved || now - entry.saved >= TTL_MS) return;
    this.entries.set(key, entry);
    return JSON.parse(entry.json);
  }

  save(text: string, from: string | null, to: string, answer: TextTranslation, now = Date.now()) {
    const key = keyFor(text, from, to);
    if (!key || answer.offline || !answer.translation?.trim() || answer.translation.length > 1024) return;
    const json = JSON.stringify(answer);
    if (json.length > 1024 || PRIVATE.test(json)) return;
    this.entries.delete(key);
    if (this.entries.size >= CAPACITY) {
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) this.entries.delete(oldest);
    }
    this.entries.set(key, { saved: now, json });
  }
}
