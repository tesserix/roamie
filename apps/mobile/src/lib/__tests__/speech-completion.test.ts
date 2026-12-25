import { File, Paths } from 'expo-file-system';
import { publicVoice } from '../public-voice';
import { afterEach, expect, jest, test } from '@jest/globals';
import * as Speech from 'expo-speech';
import { synthesizeSpeech } from '../api';
import { createAudioPlayer, setAudioModeAsync, setIsAudioActiveAsync } from 'expo-audio';
import { speak, stopSpeaking } from '../voice';

jest.mock('expo-speech', () => ({ stop: jest.fn(async () => {}), speak: jest.fn(), getAvailableVoicesAsync: jest.fn(async () => [{ identifier: 'english', language: 'en-US' }]) }));
jest.mock('../api', () => ({ synthesizeSpeech: jest.fn() }));
jest.mock('expo-audio', () => ({ createAudioPlayer: jest.fn(), setIsAudioActiveAsync: jest.fn(async () => {}), setAudioModeAsync: jest.fn(async () => {}) }));
jest.mock('expo-file-system', () => {
  const files = new Set<string>();
  return { Paths: { cache: 'file:///cache/', availableDiskSpace: 100_000_000 }, File: class {
    uri: string;
    constructor(base: string, name: string) { this.uri = base + name; }
    get exists() { return files.has(this.uri); }
    get size() { return 100; }
    get modificationTime() { return Date.now(); }
    write() { files.add(this.uri); }
    delete() { files.delete(this.uri); }
    moveSync(file: { uri: string }) { this.delete(); this.uri = file.uri; files.add(this.uri); }
  } };
});
afterEach(() => { stopSpeaking(); jest.clearAllMocks(); });

test('speech finishes only after playback completes, so listening cannot restart early', async () => {
  let completed = false;
  const playback = speak('Hello', 'en').then(result => { completed = true; return result; });
  for (let i = 0; i < 10; i++) await Promise.resolve();
  expect(Speech.speak).toHaveBeenCalledTimes(1);
  expect(completed).toBe(false);
  jest.mocked(Speech.speak).mock.calls[0][1]?.onDone?.();
  expect(await playback).toBe(true);
});

test('stopping speech releases the waiting conversation without reporting successful playback', async () => {
  const playback = speak('Hello', 'en');
  for (let i = 0; i < 10; i++) await Promise.resolve();
  stopSpeaking();
  expect(await playback).toBe(false);
  expect(synthesizeSpeech).not.toHaveBeenCalled();
});

test('an unusable installed device voice falls back to generated speech and waits for playback', async () => {
  jest.mocked(synthesizeSpeech).mockResolvedValue({ data: 'UklGRg==', mimeType: 'audio/wav' });
  let finish!: (status: { didJustFinish: boolean }) => void;
  const player = { addListener: jest.fn((_event: string, callback: typeof finish) => { finish = callback; return { remove: jest.fn() }; }), play: jest.fn(), pause: jest.fn(), remove: jest.fn() };
  jest.mocked(createAudioPlayer).mockReturnValue(player as never);
  let completed = false;
  const playback = speak('Hello', 'en').then(result => { completed = true; return result; });
  for (let i = 0; i < 10; i++) await Promise.resolve();
  const native = jest.mocked(Speech.speak).mock.calls[0][1];
  native?.onError?.(new Error('Voice data unavailable'));
  native?.onError?.(new Error('Duplicate native failure'));
  native?.onStopped?.();
  for (let i = 0; i < 20; i++) await Promise.resolve();
  expect(synthesizeSpeech).toHaveBeenCalledTimes(1);
  expect(synthesizeSpeech).toHaveBeenCalledWith('Hello', 'en', undefined, expect.any(AbortSignal));
  expect(player.play).toHaveBeenCalledTimes(1);
  expect(completed).toBe(false);
  finish({ didJustFinish: true });
  expect(await playback).toBe(true);
  expect(player.remove).toHaveBeenCalledTimes(1);
});

test('Odia without a device voice uses generated audio and waits for the listener to hear it', async () => {
  jest.mocked(synthesizeSpeech).mockResolvedValue({ data: 'UklGRg==', mimeType: 'audio/wav' });
  let finish!: (status: { didJustFinish: boolean }) => void;
  const player = { addListener: jest.fn((_event: string, callback: typeof finish) => { finish = callback; return { remove: jest.fn() }; }), play: jest.fn(), pause: jest.fn(), remove: jest.fn() };
  jest.mocked(createAudioPlayer).mockReturnValue(player as never);
  let completed = false;
  const playback = speak('ଧନ୍ୟବାଦ', 'or').then(result => { completed = true; return result; });
  for (let i = 0; i < 20; i++) await Promise.resolve();
  expect(synthesizeSpeech).toHaveBeenCalledWith('ଧନ୍ୟବାଦ', 'or', undefined, expect.any(AbortSignal));
  expect(Speech.speak).not.toHaveBeenCalled();
  expect(player.play).toHaveBeenCalledTimes(1);
  expect(completed).toBe(false);
  finish({ didJustFinish: true });
  expect(await playback).toBe(true);
  expect(player.remove).toHaveBeenCalledTimes(1);
});


test('stopping a generated voice cancels synthesis and never plays its late response', async () => {
  let finish!: (result: { data: string; mimeType: 'audio/wav' }) => void;
  jest.mocked(synthesizeSpeech).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  jest.mocked(createAudioPlayer).mockClear();
  const playback = speak('ଧନ୍ୟବାଦ', 'or');
  for (let i = 0; i < 10; i++) await Promise.resolve();
  const signal = jest.mocked(synthesizeSpeech).mock.calls[0][3]!;
  stopSpeaking();
  expect(await playback).toBe(false);
  expect(signal.aborted).toBe(true);
  finish({ data: 'UklGRg==', mimeType: 'audio/wav' });
  for (let i = 0; i < 10; i++) await Promise.resolve();
  expect(createAudioPlayer).not.toHaveBeenCalled();
});

test('native speech uses the active playback session even after hands-free recording', async () => {
  const playback = speak('Hello', 'en');
  for (let i = 0; i < 20; i++) await Promise.resolve();
  expect(setAudioModeAsync).toHaveBeenCalledWith(expect.objectContaining({ allowsRecording: false, playsInSilentMode: true }));
  expect(setIsAudioActiveAsync).toHaveBeenCalledWith(true);
  expect(Speech.speak).toHaveBeenCalledWith('Hello', expect.objectContaining({ useApplicationAudioSession: true }));
  jest.mocked(Speech.speak).mock.calls[0][1]?.onDone?.();
  expect(await playback).toBe(true);
});

test('a voice that never starts falls back once and late callbacks cannot finish the next audio', async () => {
  jest.useFakeTimers();
  try {
    jest.mocked(synthesizeSpeech).mockResolvedValue({ data: 'UklGRg==', mimeType: 'audio/wav' });
    let finish!: (status: { didJustFinish: boolean }) => void;
    const player = { addListener: jest.fn((_event: string, callback: typeof finish) => { finish = callback; return { remove: jest.fn() }; }), play: jest.fn(), pause: jest.fn(), remove: jest.fn() };
    jest.mocked(createAudioPlayer).mockReturnValue(player as never);
    const playback = speak('Hello', 'en');
    await jest.advanceTimersByTimeAsync(5000);
    expect(player.play).toHaveBeenCalledTimes(1);
    jest.mocked(Speech.speak).mock.calls[0][1]?.onDone?.();
    expect(player.remove).not.toHaveBeenCalled();
    finish({ didJustFinish: true });
    expect(await playback).toBe(true);
  } finally { jest.useRealTimers(); }
});

test('Odia player failure releases hands-free immediately instead of blocking for two minutes', async () => {
  jest.mocked(synthesizeSpeech).mockResolvedValue({ data: 'UklGRg==', mimeType: 'audio/wav' });
  let fail!: (status: { error: string }) => void;
  const player = { addListener: jest.fn((_event: string, callback: typeof fail) => { fail = callback; return { remove: jest.fn() }; }), play: jest.fn(), pause: jest.fn(), remove: jest.fn() };
  jest.mocked(createAudioPlayer).mockReturnValue(player as never);
  const playback = speak('ଧନ୍ୟବାଦ', 'or');
  for (let i = 0; i < 20; i++) await Promise.resolve();
  fail({ error: 'Cannot decode audio' });
  expect(player.remove).toHaveBeenCalledTimes(1);
  expect(await playback).toBe(false);
});

test('a native interruption before the translated voice starts falls back in the target language', async () => {
  jest.mocked(synthesizeSpeech).mockRejectedValueOnce(new Error('unavailable'));
  const playback = speak('Welcome', 'en');
  for (let i = 0; i < 20; i++) await Promise.resolve();
  const options = jest.mocked(Speech.speak).mock.calls[0][1];
  options?.onStopped?.();
  expect(await playback).toBe(false);
  expect(synthesizeSpeech).toHaveBeenCalledWith('Welcome', 'en', undefined, expect.any(AbortSignal));
  expect(options?.language).toBe('en-US');
});

test('a translation with studio support uses the chosen studio voice before an installed voice', async () => {
  jest.mocked(synthesizeSpeech).mockResolvedValueOnce({ data: 'UklGRg==', mimeType: 'audio/wav' });
  let finish!: (status: { didJustFinish: boolean }) => void;
  const player = { addListener: jest.fn((_event: string, callback: typeof finish) => { finish = callback; return { remove: jest.fn() }; }), play: jest.fn(), pause: jest.fn(), remove: jest.fn() };
  jest.mocked(createAudioPlayer).mockReturnValue(player as never);
  const playback = speak('Hello', 'en', 'translation', 'male', true);
  for (let i = 0; i < 20; i++) await Promise.resolve();
  expect(synthesizeSpeech).toHaveBeenCalledWith('Hello', 'en', 'male', expect.any(AbortSignal));
  expect(Speech.speak).not.toHaveBeenCalled();
  finish({ didJustFinish: true });
  expect(await playback).toBe(true);
});

test('an unavailable studio voice falls back once to matching device speech', async () => {
  jest.mocked(synthesizeSpeech).mockRejectedValueOnce(new Error('service unavailable'));
  const playback = speak('Hello', 'en', 'translation', 'female', true);
  for (let i = 0; i < 20; i++) await Promise.resolve();
  expect(synthesizeSpeech).toHaveBeenCalledTimes(1);
  expect(Speech.speak).toHaveBeenCalledTimes(1);
  jest.mocked(Speech.speak).mock.calls[0][1]?.onDone?.();
  expect(await playback).toBe(true);
});

test('a studio player that cannot start releases its file and uses the device voice once', async () => {
  jest.mocked(synthesizeSpeech).mockResolvedValueOnce({ data: 'UklGRg==', mimeType: 'audio/wav' });
  let report!: (status: { error?: string; didJustFinish?: boolean }) => void;
  const player = { addListener: jest.fn((_event: string, callback: typeof report) => { report = callback; return { remove: jest.fn() }; }), play: jest.fn(), pause: jest.fn(), remove: jest.fn() };
  jest.mocked(createAudioPlayer).mockReturnValue(player as never);
  const playback = speak('Hello', 'en', 'turn', 'female', true);
  for (let i = 0; i < 20; i++) await Promise.resolve();
  report({ error: 'Cannot decode audio' });
  report({ didJustFinish: true });
  for (let i = 0; i < 20; i++) await Promise.resolve();
  expect(player.remove).toHaveBeenCalledTimes(1);
  expect(Speech.speak).toHaveBeenCalledTimes(1);
  jest.mocked(Speech.speak).mock.calls[0][1]?.onDone?.();
  expect(await playback).toBe(true);
  expect(synthesizeSpeech).toHaveBeenCalledTimes(1);
});

test('a late studio response cannot talk over the fallback or restart listening', async () => {
  jest.useFakeTimers();
  try {
    let late!: (value: { data: string; mimeType: 'audio/wav' }) => void;
    jest.mocked(synthesizeSpeech).mockImplementationOnce(() => new Promise(resolve => { late = resolve; }));
    const playback = speak('Hello', 'en', 'turn', 'female', true);
    await jest.advanceTimersByTimeAsync(23000);
    expect(jest.mocked(synthesizeSpeech).mock.calls[0][3]?.aborted).toBe(true);
    expect(Speech.speak).toHaveBeenCalledTimes(1);
    late({ data: 'UklGRg==', mimeType: 'audio/wav' });
    await jest.advanceTimersByTimeAsync(100);
    expect(createAudioPlayer).not.toHaveBeenCalled();
    jest.mocked(Speech.speak).mock.calls[0][1]?.onDone?.();
    expect(await playback).toBe(true);
  } finally { jest.useRealTimers(); }
});

test('plays the approved first sentence while fetching the remainder exactly once',async()=>{
 const callbacks: ((s:{didJustFinish:boolean})=>void)[]=[];
 const play=jest.fn();
 jest.mocked(createAudioPlayer).mockImplementation(()=>({addListener:(_e:string,cb:typeof callbacks[number])=>{callbacks.push(cb);return {remove:jest.fn()};},play,pause:jest.fn(),remove:jest.fn()}) as never);
 jest.mocked(synthesizeSpeech).mockResolvedValue({data:'UklGRg==',mimeType:'audio/wav'});
 const result=speak('Hello. Welcome.', 'en',undefined,'female',true,{text:'Hello.',voice:'female',audio:{data:'UklGRg==',mimeType:'audio/wav'}});
 for(let i=0;i<15;i++)await Promise.resolve();
 expect(synthesizeSpeech).toHaveBeenCalledWith('Welcome.','en','female',expect.any(AbortSignal));
 expect(play).toHaveBeenCalledTimes(1);
 callbacks[0]({didJustFinish:true});
 for(let i=0;i<15;i++)await Promise.resolve();
 expect(play).toHaveBeenCalledTimes(2);
 callbacks[1]({didJustFinish:true});
 expect(await result).toBe(true);
});

test('stopping during lookahead cancels the download and never plays a stale continuation', async () => {
  let resolve!: (clip: {data:string;mimeType:'audio/wav'}) => void;
  jest.mocked(synthesizeSpeech).mockImplementationOnce(() => new Promise(done => { resolve=done; }));
  const player={addListener:jest.fn(()=>({remove:jest.fn()})),play:jest.fn(),pause:jest.fn(),remove:jest.fn()};
  jest.mocked(createAudioPlayer).mockReturnValue(player as never);
  const result=speak('Hello. Next.', 'en',undefined,'female',true,{text:'Hello.',voice:'female',audio:{data:'UklGRg==',mimeType:'audio/wav'}});
  for(let i=0;i<15;i++) await Promise.resolve();
  stopSpeaking();
  expect(await result).toBe(false);
  expect(jest.mocked(synthesizeSpeech).mock.calls[0][3]?.aborted).toBe(true);
  resolve({data:'UklGRg==',mimeType:'audio/wav'});
  await Promise.resolve();
  expect(player.play).toHaveBeenCalledTimes(1);
  expect(player.remove).toHaveBeenCalledTimes(1);
});

test('prefetches only one approved phrase per clip and completes in order',async()=>{
 const callbacks: ((s:{didJustFinish:boolean})=>void)[]=[];
 const play=jest.fn();
 jest.mocked(createAudioPlayer).mockImplementation(()=>({addListener:(_e:string,cb:typeof callbacks[number])=>{callbacks.push(cb);return {remove:jest.fn()};},play,pause:jest.fn(),remove:jest.fn()}) as never);
 const audio={data:'UklGRg==',mimeType:'audio/wav' as const};
 jest.mocked(synthesizeSpeech).mockResolvedValue(audio);
 const result=speak('पहला। दूसरा। तीसरा।','hi',undefined,'female',true,{text:'पहला।',voice:'female',audio,continuations:[' दूसरा।',' तीसरा।']},'trace');
 const flush=async()=>{for(let i=0;i<15;i++)await Promise.resolve();};
 await flush();
 expect(jest.mocked(synthesizeSpeech).mock.calls.map(c=>c[0])).toEqual(['दूसरा।']);
 callbacks[0]({didJustFinish:true});
 await flush();
 expect(synthesizeSpeech).toHaveBeenLastCalledWith('तीसरा।','hi','female',expect.any(AbortSignal),'trace');
 callbacks[1]({didJustFinish:true});
 await flush();
 expect(play).toHaveBeenCalledTimes(3);
 callbacks[2]({didJustFinish:true});
 expect(await result).toBe(true);
});

test('ignores mismatched continuation text',async()=>{
 const audio={data:'UklGRg==',mimeType:'audio/wav' as const};
 jest.mocked(synthesizeSpeech).mockResolvedValue(audio);
 const result=speak('One. Two.', 'en',undefined,'female',true,{text:'One.',voice:'female',audio,continuations:[' Different.']});
 for(let i=0;i<15;i++)await Promise.resolve();
 expect(synthesizeSpeech).toHaveBeenCalledWith('Two.','en','female',expect.any(AbortSignal));
 stopSpeaking();
 expect(await result).toBe(false);
});

test('a failed continuation never replays a spoken phrase or requests later phrases',async()=>{
 let finish!: (status:{didJustFinish:boolean})=>void;
 const play=jest.fn();
 jest.mocked(createAudioPlayer).mockImplementation(()=>({addListener:(_e:string,cb:typeof finish)=>{finish=cb;return {remove:jest.fn()};},play,pause:jest.fn(),remove:jest.fn()}) as never);
 jest.mocked(synthesizeSpeech).mockRejectedValueOnce(new Error('unavailable'));
 const result=speak('One. Two. Three.', 'en',undefined,'female',true,{text:'One.',voice:'female',audio:{data:'UklGRg==',mimeType:'audio/wav'},continuations:[' Two.',' Three.']});
 for(let i=0;i<15;i++)await Promise.resolve();
 finish({didJustFinish:true});
 expect(await result).toBe(false);
 expect(synthesizeSpeech).toHaveBeenCalledTimes(1);
 expect(play).toHaveBeenCalledTimes(1);
 expect(Speech.speak).not.toHaveBeenCalled();
});

test('repeated public studio clips replay from disk only after successful playback', async () => {
  jest.mocked(synthesizeSpeech).mockResolvedValue({ data: 'UklGRg==', mimeType: 'audio/wav' });
  let finish!: (status: { didJustFinish: boolean }) => void;
  const player = { addListener: jest.fn((_event: string, callback: typeof finish) => { finish = callback; return { remove: jest.fn() }; }), play: jest.fn(), pause: jest.fn(), remove: jest.fn() };
  jest.mocked(createAudioPlayer).mockReturnValue(player as never);
  async function replay(text: string, gender: 'male' | 'female') {
    const playback = speak(text, 'en', text, gender, true);
    for (let i = 0; i < 24; i++) await Promise.resolve();
    finish({ didJustFinish: true });
    expect(await playback).toBe(true);
  }
  await replay('train station', 'female');
  await replay('train station', 'female');
  expect(synthesizeSpeech).toHaveBeenCalledTimes(1);
  await replay('train station', 'male');
  await replay('private message', 'female');
  await replay('private message', 'female');
  expect(synthesizeSpeech).toHaveBeenCalledTimes(4);
});

test('voice slots evict old clips and ignore large files or low storage', () => {
  const clip = () => {
    const file = new File(Paths.cache, 'temp.wav');
    file.write('data');
    return file;
  };
  const station = () => publicVoice('gare', 'fr', 'male');
  const tickets = () => publicVoice('guichet', 'fr', 'male');
  expect(station()?.retain?.(clip())).toBe(true);
  expect(station()?.hit).toBeDefined();
  expect(tickets()?.retain?.(clip())).toBe(true);
  expect(station()?.hit).toBeUndefined();
  const big = clip();
  Object.defineProperty(big, 'size', { value: 128 * 1024 + 1 });
  expect(station()?.retain?.(big)).toBeUndefined();
  const space = Paths.availableDiskSpace;
  try {
    Object.defineProperty(Paths, 'availableDiskSpace', { value: 1024, configurable: true });
    expect(station()?.retain?.(clip())).toBeUndefined();
    expect(tickets()?.hit).toBeDefined();
  } finally { Object.defineProperty(Paths, 'availableDiskSpace', { value: space }); }
});

test('a device voice that has already spoken never restarts the passage in a different voice', async () => {
  const result = speak('First sentence. Second sentence.', 'en');
  for (let i = 0; i < 20; i++) await Promise.resolve();
  const options = jest.mocked(Speech.speak).mock.calls[0][1];
  options?.onStart?.();
  options?.onError?.(new Error('Interrupted'));
  expect(synthesizeSpeech).not.toHaveBeenCalled();
  expect(await result).toBe(false);
});
