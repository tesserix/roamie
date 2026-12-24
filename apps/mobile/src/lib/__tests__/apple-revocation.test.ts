import { beforeEach, expect, jest, test } from '@jest/globals';
import * as Apple from 'expo-apple-authentication';
import { Platform } from 'react-native';
import { appleDeletionCode } from '../apple-revocation';

let mockToken = '';
jest.mock('../auth-client', () => ({ session: { accessToken: async () => mockToken } }));
jest.mock('expo-apple-authentication', () => ({ signInAsync: jest.fn() }));

const jwt = (username: string) => `h.${Buffer.from(JSON.stringify({ username })).toString('base64url')}.s`;
const signIn = jest.mocked(Apple.signInAsync);
beforeEach(() => { signIn.mockReset(); Platform.OS = 'ios'; mockToken = jwt('signinwithapple_000.abc'); });

test('an Apple traveller confirms with Apple and yields a one-time code', async () => {
  signIn.mockResolvedValue({ authorizationCode: 'one-time' } as Apple.AppleAuthenticationCredential);
  await expect(appleDeletionCode()).resolves.toBe('one-time');
});
test.each([['Google_123'], ['']])('other sign-ins are never asked (%s)', async username => {
  mockToken = jwt(username);
  await expect(appleDeletionCode()).resolves.toBeUndefined();
  expect(signIn).not.toHaveBeenCalled();
});
test('Android has no Apple sheet', async () => {
  Platform.OS = 'android';
  await expect(appleDeletionCode()).resolves.toBeUndefined();
  expect(signIn).not.toHaveBeenCalled();
});
test('cancelling Apple keeps the account', async () => {
  signIn.mockRejectedValue(Object.assign(new Error('cancelled'), { code: 'ERR_REQUEST_CANCELED' }));
  await expect(appleDeletionCode()).rejects.toThrow('Confirm with Apple');
});
test('a broken Apple sheet never blocks deletion', async () => {
  signIn.mockRejectedValue(Object.assign(new Error('unknown'), { code: 'ERR_REQUEST_UNKNOWN' }));
  await expect(appleDeletionCode()).resolves.toBeUndefined();
});
