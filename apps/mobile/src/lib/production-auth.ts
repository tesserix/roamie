import type { AuthConfig } from './auth-client';

const origin = 'https://roamie-production-838547582458.auth.ap-south-1.amazoncognito.com';
const developmentPool = 'ap-south-1_ziaXoE5Ax';

export function trustedProductionLogin(config: AuthConfig, pinnedIssuer: string | undefined): boolean {
  return !!pinnedIssuer
    && /^https:\/\/cognito-idp\.ap-south-1\.amazonaws\.com\/ap-south-1_[A-Za-z0-9]+$/.test(pinnedIssuer)
    && !pinnedIssuer.endsWith('/' + developmentPool)
    && config.provider === 'cognito'
    && config.issuer === pinnedIssuer
    && config.authorizationEndpoint === origin + '/oauth2/authorize'
    && config.tokenEndpoint === origin + '/oauth2/token'
    && config.providers?.google === 'Google'
    && config.providers?.apple === 'SignInWithApple'
    && !!config.clientIds?.ios && !!config.clientIds.android
    && config.clientIds.ios !== config.clientIds.android;
}
