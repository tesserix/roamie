import { File, Paths } from 'expo-file-system';
import type { VoiceGender } from './api';
import { publicTerm } from './public-terms';

const MAX_BYTES = 128 * 1024;
const TTL = 7 * 24 * 60 * 60 * 1000;

// Two slots per language and voice. 8 languages × 2 voices × 2 slots ≤ 4 MiB.
// Use only catalogue indices, never private text or microphone audio.
export function publicVoice(text: string, language: string, gender?: VoiceGender) {
  const index = publicTerm(text, language);
  if (index < 0 || (gender && gender !== 'male' && gender !== 'female')) return;
  const file = (id: number) => new File(Paths.cache, `travel-v1-${language}-${gender ?? 'female'}-${id}.wav`);
  try {
    const target = file(index);
    if (target.exists) {
      const age = Date.now() - (target.modificationTime ?? 0);
      if (age >= 0 && age < TTL && target.size > 44 && target.size <= MAX_BYTES) return { hit: target };
      target.delete();
    }
    return {
      retain(played: File) {
        try {
          if (played.size <= 44 || played.size > MAX_BYTES || !(Paths.availableDiskSpace > 50 * 1024 * 1024)) return;
          for (let i = index % 2; i < 8; i += 2) {
            const old = file(i);
            if (old.exists) old.delete();
          }
          played.moveSync(target);
          return true;
        } catch { return false; }
      },
    };
  } catch { return; }
}
