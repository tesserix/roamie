import type { AuthConfig } from './auth-client';

const origin = 'https://roamie-production-838547582458.auth.ap-south-1.amazoncognito.com';
const developmentPool = 'ap-south-1_ziaXoE5Ax';

export function trustedProductionLogin(config: AuthConfig, pinnedIssuer: string | undefined, googlePreview = false): boolean {
  return !!pinnedIssuer
    && /^https:\/\/cognito-idp\.ap-south-1\.amazonaws\.com\/ap-south-1_[A-Za-z0-9]+$/.test(pinnedIssuer)
    && !pinnedIssuer.endsWith('/' + developmentPool)
    && config.provider === 'cognito'
    && config.issuer === pinnedIssuer
    && config.authorizationEndpoint === origin + '/oauth2/authorize'
    && config.tokenEndpoint === origin + '/oauth2/token'
    && config.providers?.google === 'Google'
    && (googlePreview ? config.providers.apple === undefined : config.providers.apple === 'SignInWithApple')
    && !!config.clientIds?.ios && !!config.clientIds.android
    && config.clientIds.ios !== config.clientIds.android;
}

export function productionLogin(): AuthConfig {
  const issuer = process.env.EXPO_PUBLIC_COGNITO_ISSUER;
  const googlePreview = process.env.EXPO_PUBLIC_GOOGLE_PREVIEW === 'true';
  const config: AuthConfig = {
    issuer: issuer ?? '',
    provider: 'cognito',
    authorizationEndpoint: origin + '/oauth2/authorize',
    tokenEndpoint: origin + '/oauth2/token',
    clientIds: {
      ios: process.env.EXPO_PUBLIC_COGNITO_IOS_CLIENT_ID ?? '',
      android: process.env.EXPO_PUBLIC_COGNITO_ANDROID_CLIENT_ID ?? '',
    },
    providers: googlePreview ? { google: 'Google' } : { google: 'Google', apple: 'SignInWithApple' },
  };
  if (!trustedProductionLogin(config, issuer, googlePreview)) {
    throw new Error('Sign-in is not configured yet. Please try again later.');
  }
  return config;
}
