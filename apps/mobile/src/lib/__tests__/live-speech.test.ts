import { jest, expect, test } from '@jest/globals';
import { LiveSpeech, supportsPair } from '../live-speech';
import { encode } from 'base64-arraybuffer';

const frame = encode(new ArrayBuffer(3200));
const pair = { mine: 'en', partner: 'hi' };
function fixture() {
  const socket = {
    readyState: 0,
    send: jest.fn<(value: ArrayBuffer | string) => void>(),
    close: jest.fn(),
    onopen: jest.fn(),
    onmessage: jest.fn(),
  };
  const draft = jest.fn();
  let allowed = true;
  const connect = jest.fn(() => socket as unknown as WebSocket);
  const live = new LiveSpeech(
    pair,
    draft,
    async () => 'token',
    () => allowed,
    connect,
  );
  const open = async () => {
    await Promise.resolve();
    socket.readyState = 1;
    socket.onopen();
  };
  return {
    live,
    socket,
    draft,
    connect,
    open,
    revoke: () => {
      allowed = false;
    },
  };
}
test('bounded pre-roll, binary frames, partial only for display, final linked to gateway trace', async () => {
  const { live, socket, draft, connect, open } = fixture();
  live.begin();
  for (let i = 0; i < 40; i++) live.frame(frame, false);
  expect(connect).not.toHaveBeenCalled();
  live.frame(frame, true);
  await open();
  expect(socket.send).toHaveBeenCalledTimes(6);
  expect((socket.send.mock.calls[1][0] as ArrayBuffer).byteLength).toBe(3200);
  socket.onmessage({ data: JSON.stringify({ partial: 'draft' }) });
  expect(draft).toHaveBeenCalledWith('draft');
  const result = live.finish();
  const requestId = '01914673-814c-7123-9c4d-84189569fcde';
  socket.onmessage({ data: JSON.stringify({ final: 'hello', requestId }) });
  expect(await result).toEqual({ text: 'hello', traceId: requestId });
  live.begin();
  live.frame(frame, true);
  expect(connect).toHaveBeenCalledTimes(1);
  live.close();
});
test('revocation aborts and stale results cannot be used', async () => {
  const { live, socket, open, revoke } = fixture();
  live.begin();
  live.frame(frame, true);
  await open();
  revoke();
  live.frame(frame, true);
  expect(socket.close).toHaveBeenCalled();
  expect(await live.finish()).toBeUndefined();
  expect(supportsPair('en', 'en')).toBe(false);
  expect(supportsPair('en', 'xx')).toBe(false);
});
test('a slow socket falls back without dropping words', async () => {
  const { live, open, socket } = fixture();
  live.begin();
  for (let i = 0; i < 14; i++) live.frame(frame, true);
  await open();
  expect(socket.send).not.toHaveBeenCalled();
  expect(await live.finish()).toBeUndefined();
});
