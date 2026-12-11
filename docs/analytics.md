# Product analytics

The mobile app sends events to PostHog project **`tesserix`** (id 380533, EU cloud) in
the Tesserix Pty Ltd organization. Every event carries `product=roamie` and
`environment` (`EXPO_PUBLIC_APP_ENV`), so filter on both.

Analytics is off unless `EXPO_PUBLIC_POSTHOG_KEY` is set. It lives in the EAS `development`
environment (`eas env:list --environment development`), not in git; no other environment has it. Before enabling `preview` or `production`, update `services/api/public/privacy.html`
and the App Store / Play data-safety labels to disclose analytics and diagnostics.

## Privacy rules

- The only identifier is the account subject (`identify(sub)`); no email or name.
- No free text, places, coordinates, amounts, photos or prompts. Only enums, counts,
  language and currency codes.
- API paths are normalised (`/v1/trips/:id/profile`) and query strings are dropped.
- Session replay is off. IP addresses are anonymised at the project level.

## Events

| Event | Where | Properties |
|---|---|---|
| `$screen` | `components/app-tabs.tsx` | screen path |
| Application lifecycle, `$exception` | SDK | uncaught errors and unhandled rejections |
| `sign_in_started` / `_completed` / `_cancelled` / `_failed` | `lib/auth.tsx` | `method`, `reason` |
| `signed_out` | `lib/sign-out.ts` | then `reset()` |
| `profile_saved` | `lib/store.tsx` | `language`, `home_currency`, `diet`, `has_budget` |
| `expense_added` / `expense_removed` | `lib/store.tsx` | `category`, `currency`, `backdated` / `card_payment` |
| `card_payments_captured`, `wallet_cleared` | `lib/store.tsx` | `count` |
| `trip_created` / `trip_updated` / `trip_removed` | `lib/trip-store.tsx` | `days`, `stops`, `photos`, `trip_count` |
| `api_request` | `lib/trip-api.ts` | `endpoint`, `method`, `status`, `duration_ms`, `aborted` |
| `offline_translation` | `lib/api.ts` | `kind`, language codes |
| `offline_languages_download_started`, `offline_language_removed` | `lib/offline-translation.ts` | `count`, `cellular`, `language` |
| `emergency_call_started` | `app/sos.tsx` | none |

`api_request` covers every online feature: translation, conversation, signs, receipts,
statements, nearby, FX, groups, trips, planning and memories. Break it down by `endpoint`.
