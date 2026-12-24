import Constants from 'expo-constants';
import { useEffect } from 'react';
import { Platform } from 'react-native';
import type { PostHog } from 'posthog-react-native';

// IDs and enum codes only: never translation text, media, names, emails or places.
export type AppEvent =
  | 'sign_in_completed' | 'sign_in_failed' | 'ai_consent_answered' | 'request_failed'
  | 'translation_completed' | 'receipt_scanned' | 'statement_scanned' | 'trip_planned' | 'memory_video_created'
  | 'nearby_searched' | 'group_created' | 'group_joined' | 'group_changed'
  | 'speech_generated' | 'destination_searched' | 'travel_advice_requested' | 'travel_profile_saved'
  | 'trip_created' | 'expense_added' | 'sos_call_started' | 'account_deletion_requested';

type Properties = Record<string, string | number | boolean>;
let client: PostHog | null | undefined;

function analytics(): PostHog | null {
  if (client !== undefined) return client;
  const key = process.env.EXPO_PUBLIC_POSTHOG_KEY;
  if (!key) return (client = null);
  // Loaded only when a key is set, so tests and keyless builds never touch the SDK.
  const { PostHog: Client } = require('posthog-react-native') as typeof import('posthog-react-native');
  // Stamped per event: register() misses the launch events and is cleared by reset().
  const tags = {
    environment: 'production',
    app: 'mobile',
    platform: Platform.OS,
    app_version: Constants.expoConfig?.version ?? '',
  };
  client = new Client(key, {
    // Launch links can carry the sign-in code, so no URL property is ever sent.
    before_send: event => {
      if (!event) return event;
      const { url, $current_url, $referrer, $referring_domain, ...properties } = event.properties ?? {};
      return { ...event, properties: { ...properties, ...tags } };
    },
    host: 'https://eu.i.posthog.com',
    persistence: 'file',
    customStorage: require('@react-native-async-storage/async-storage').default,
    captureAppLifecycleEvents: true,
    enableSessionReplay: false,
    disableSurveys: true,
    preloadFeatureFlags: false,
    personProfiles: 'identified_only',
  });
  return client;
}

// Analytics must never break a feature.
function send(work: (ph: PostHog) => void) {
  try {
    const ph = analytics();
    if (ph) work(ph);
  } catch {}
}

export const trackEvent = (name: AppEvent, properties?: Properties) => send(ph => { ph.capture(name, properties); });
export const identifyAccount = (subject: string) => send(ph => { ph.identify(subject); });
export const resetAnalytics = () => send(ph => { ph.reset(); });

export function useAnalyticsAccount(subject: string | undefined) {
  // Starts the client at launch so app opens are counted before sign-in.
  useEffect(() => { send(() => {}); }, []);
  useEffect(() => {
    if (!subject) return;
    identifyAccount(subject);
    return resetAnalytics;
  }, [subject]);
}

// Screen names are route patterns such as "(tabs)/trips", so record ids stay on the device.
export function useScreenTracking(segments: string[]) {
  const name = segments.join('/') || 'index';
  useEffect(() => { send(ph => { void ph.screen(name); }); }, [name]);
}

type Payload = { audio?: unknown; mine?: unknown; partner?: unknown; from?: unknown; to?: unknown; durationSeconds?: unknown; language?: unknown; specialist?: unknown; change?: { action?: unknown } };

const planning = /^\/v1\/trips\/[^/]+\/planning$/;

const code = (value: unknown) => typeof value === 'string' && /^[\p{L} ()_-]{2,30}$/u.test(value) ? value : undefined;
const pick = (values: Record<string, string | number | undefined>): Properties =>
  Object.fromEntries(Object.entries(values).filter((entry): entry is [string, string | number] => entry[1] !== undefined));

function eventFor(path: string, method: string, payload: Payload = {}): [AppEvent, Properties] | null {
  const [route, query = ''] = path.split('?');
  if (route === '/v1/nearby') return ['nearby_searched', pick({ kind: code(new URLSearchParams(query).get('kind')) })];
  if (method === 'PUT' && /^\/v1\/trips\/[^/]+\/profile$/.test(route)) return ['travel_profile_saved', {}];
  if (method !== 'POST') return null;
  const { mine, partner, from, to, change } = payload;
  if (route === '/v1/talk/turn') return ['translation_completed', pick({ mode: payload.audio ? 'voice' : 'conversation', from: code(mine), to: code(partner) })];
  if (route === '/v1/translate/text') return ['translation_completed', pick({ mode: 'text', from: code(from), to: code(to) })];
  if (route === '/v1/signs/translate') return ['translation_completed', pick({ mode: 'photo', to: code(to) })];
  if (route === '/v1/talk/speech') return ['speech_generated', pick({ language: code(payload.language) })];
  if (route === '/v1/trip-manager' || planning.test(route)) return ['travel_advice_requested', pick({ specialist: code(payload.specialist) })];
  if (route === '/v1/destinations/search') return ['destination_searched', {}];
  if (route === '/v1/auth/deletion-request') return ['account_deletion_requested', {}];
  if (route === '/v1/receipts/extract') return ['receipt_scanned', {}];
  if (route === '/v1/statements/extract') return ['statement_scanned', {}];
  if (route === '/v1/trips/plan') return ['trip_planned', {}];
  if (route === '/v1/memories/render') return ['memory_video_created', pick({ seconds: typeof payload.durationSeconds === 'number' ? payload.durationSeconds : undefined })];
  if (route === '/v1/groups') return ['group_created', {}];
  if (/^\/v1\/groups\/[^/]+\/join$/.test(route)) return ['group_joined', {}];
  if (/^\/v1\/groups\/[^/]+\/commands$/.test(route)) return ['group_changed', pick({ action: code(change?.action) })];
  return null;
}

export function trackRequest(path: string, method: string, payload: unknown, failure?: { code: string; status?: number }, timing?: {headersMs:number;totalMs:number;server?:string|null}) {
  const event = eventFor(path, method, payload as Payload | undefined);
  if (!event) return;
  const [name, properties] = event;
  if (timing && (path === '/v1/talk/turn' || path === '/v1/talk/speech')) {
    properties.headers_ms = Math.round(timing.headersMs);
    properties.request_ms = Math.round(timing.totalMs);
    const duration = /^turn;dur=(\d{1,6})$/.exec(timing.server ?? '');
    if (duration) properties.server_ms = Number(duration[1]);
  }
  if (failure) trackEvent('request_failed', pick({ feature: name, code: failure.code, status: failure.status }));
  else trackEvent(name, properties);
}
