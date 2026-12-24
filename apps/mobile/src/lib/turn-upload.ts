import { gzipSync, strToU8 } from 'fflate';
import type { TurnRequest } from './api';

// Preserve native 16 kHz mono samples. Only remove entire 100 ms frames
// before the recorder's pre-roll. Never trim a legacy or unfamiliar file.
export function turnUpload(input: TurnRequest) {
  const {audio, ...metadata} = input;
  if (!audio || !('bytes' in audio)) return input;
  let wav = audio.bytes;
  if (wav.length <= 44 || wav.length > 960044) throw new Error('Invalid recording length.');
  const header = new DataView(wav.buffer, wav.byteOffset, 44);
  const skip = 32 * audio.trimMs;
  if (skip > 0 && skip % 3200 === 0 && skip + 44 < wav.length &&
      header.getUint32(0) === 0x52494646 && header.getUint32(36) === 0x64617461 &&
      header.getUint32(40, true) === wav.length - 44) {
    const trimmed = new Uint8Array(wav.length - skip);
    trimmed.set(wav.subarray(0, 44));
    trimmed.set(wav.subarray(44 + skip), 44);
    const view = new DataView(trimmed.buffer);
    view.setUint32(4, trimmed.length - 8, true);
    view.setUint32(40, trimmed.length - 44, true);
    wav = trimmed;
  }
  const prefix = strToU8(JSON.stringify({...metadata, history: []}) + '\n');
  const compressed = gzipSync(wav, {level: 1, mtime: 0});
  const packet = new Uint8Array(prefix.length + compressed.length);
  packet.set(prefix);
  packet.set(compressed, prefix.length);
  return packet.buffer;
}
