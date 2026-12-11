import PostHog from 'posthog-react-native';

const key = process.env.EXPO_PUBLIC_POSTHOG_KEY;

// Analytics is off unless a build profile sets the key. Never send free text, places, amounts, photos or emails:
// only event names, enums, counts and language codes. The account subject is the only identifier.
export const analytics = new PostHog(key || 'phc_disabled', {
  host: process.env.EXPO_PUBLIC_POSTHOG_HOST || 'https://eu.i.posthog.com',
  disabled: !key,
  personProfiles: 'identified_only',
  captureAppLifecycleEvents: true,
  enableSessionReplay: false,
  errorTracking: { autocapture: { uncaughtExceptions: true, unhandledRejections: true } },
});
void analytics.register({ product: 'roamie', environment: process.env.EXPO_PUBLIC_APP_ENV || 'production' });

type Props = Record<string, string | number | boolean | null>;
export function track(event: string, props?: Props): void {
  analytics.capture(event, props);
}

// IDs in paths become ':id' so endpoints group together and no record identifiers leave the device.
export const endpointOf = (path: string) => path.split('?')[0].replace(/^\/v1\/(trips|groups)\/(?!plan$)[^/]+/, '/v1/$1/:id');
