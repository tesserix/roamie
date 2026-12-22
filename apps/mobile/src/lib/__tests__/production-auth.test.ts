import { loadAuthConfig } from '../auth-client';
import { expect, test } from '@jest/globals';
import { trustedProductionLogin } from '../production-auth';

const issuer = 'https://cognito-idp.ap-south-1.amazonaws.com/ap-south-1_Example01';
const hostedOrigin = 'https://roamie-production-838547582458.auth.ap-south-1.amazoncognito.com';
const config = {
  issuer,
  provider: 'cognito' as const,
  authorizationEndpoint: hostedOrigin + '/oauth2/authorize',
  tokenEndpoint: hostedOrigin + '/oauth2/token',
  clientIds: { ios: 'ios', android: 'android' },
  providers: { google: 'Google', apple: 'SignInWithApple' },
};

test('production sign-in binds both native clients and providers to the pinned Mumbai pool', () => {
  expect(trustedProductionLogin(config, issuer)).toBe(true);
  expect(trustedProductionLogin(config, undefined)).toBe(false);
  for (const invalid of [
    { ...config, providers: { google: 'Google' } },
    { ...config, tokenEndpoint: 'https://wrong.example/oauth2/token' },
    { ...config, clientIds: { ios: 'ios', android: 'ios' } },
    { ...config, issuer: issuer.replace('Example01','ziaXoE5Ax') },
    { ...config, issuer: issuer.replaceAll('ap-south-1','ap-southeast-2') },
  ]) expect(trustedProductionLogin(invalid, invalid.issuer)).toBe(false);
});

test('production API accepts its pinned provider contract and fails closed without a pin', async () => {
  const original = global.fetch;
  const originalIssuer = process.env.EXPO_PUBLIC_COGNITO_ISSUER;
  try {
    global.fetch = async () => ({ ok: true, json: async () => config }) as Response;
    process.env.EXPO_PUBLIC_COGNITO_ISSUER = issuer;
    await expect(loadAuthConfig()).resolves.toEqual(config);
    delete process.env.EXPO_PUBLIC_COGNITO_ISSUER;
    await expect(loadAuthConfig()).rejects.toThrow('Sign-in is not configured');
  } finally {
    global.fetch = original;
    if (originalIssuer === undefined) delete process.env.EXPO_PUBLIC_COGNITO_ISSUER;
    else process.env.EXPO_PUBLIC_COGNITO_ISSUER = originalIssuer;
  }
});
