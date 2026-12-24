import * as AppleAuthentication from 'expo-apple-authentication';
import { Platform } from 'react-native';
import { session } from './auth-client';

function username(token: string): string {
  try {
    const part = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    return String(JSON.parse(atob(part.padEnd(Math.ceil(part.length / 4) * 4, '='))).username ?? '');
  } catch { return ''; }
}

/** A fresh Apple code lets the API end Sign in with Apple while deleting the account. */
export async function appleDeletionCode(): Promise<string | undefined> {
  if (Platform.OS !== 'ios') return undefined;
  if (!username(await session.accessToken()).toLowerCase().startsWith('signinwithapple_')) return undefined;
  try {
    return (await AppleAuthentication.signInAsync()).authorizationCode ?? undefined;
  } catch (problem) {
    if ((problem as { code?: string }).code === 'ERR_REQUEST_CANCELED') throw new Error('Confirm with Apple to delete your account.');
    return undefined;
  }
}
