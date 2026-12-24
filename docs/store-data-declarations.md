# Store data declarations

Answers for Google Play **Data safety** and App Store **App Privacy**, derived from
the code. Update this file in the same change that alters what the app sends.

## Links

| Field | Value |
|---|---|
| Privacy policy (both stores) | https://roamie-api.tesserix.app/privacy |
| Account deletion URL (Play) | https://roamie-api.tesserix.app/account-deletion |
| In-app deletion | Profile & settings → Delete my account |
| Retention after request | Deleted immediately, or after a 30-day restore window the user chooses |

`.github/workflows/store-pages.yml` checks both pages daily.

## Common answers

- Account creation: yes, through Google or Apple sign-in.
- Encrypted in transit: yes. Users can request deletion: yes.
- Shared with third parties: none. Cognito, Google Cloud, TypeSafe JEV, PostHog,
  Resend and travel data providers act on our behalf or on the user's request.
- Tracking, advertising, data sale: none.
- All data below is linked to the user's account. None is used for tracking.

## Data types

| Data | Play type | Apple type | Required | Purpose |
|---|---|---|---|---|
| Name, email | Name, Email address | Name, Email Address | Yes | Account, app functionality |
| Account ID | User IDs | User ID | Yes | App functionality, analytics |
| Analytics install ID | Device or other IDs | Device ID | Yes | Analytics |
| Group members' email, WhatsApp number | Email address, Phone number | Email Address, Phone Number | No | App functionality |
| Accessibility and food preferences | Health info | Health | No | App functionality |
| Expenses, receipts, statements | Other financial info | Other Financial Info | No | App functionality |
| Nearby coordinates (not stored) | Precise location, processed ephemerally | Precise Location | No | App functionality |
| Network-derived location (PostHog) | Approximate location | Coarse Location | Yes | Analytics |
| Sign, receipt, postcard, memory photos | Photos | Photos or Videos | No | App functionality |
| Voice recordings | Voice or sound recordings | Audio Data | No | App functionality |
| Chosen soundtrack upload | Music files | Audio Data | No | App functionality |
| Uploaded statements and documents | Files and docs | Other User Content | No | App functionality |
| Translation text, trip preferences, notes | Other user-generated content | Other User Content | No | App functionality |
| Feature use and outcomes | App interactions | Product Interaction | Yes | Analytics |
| Error codes, request timing | Diagnostics | Performance Data, Other Diagnostic Data | Yes | Analytics, app functionality |
| Support email | Other in-app messages | Customer Support | No | App functionality |

## Health information

Accessibility and food preferences can reveal a disability or allergy, so both
stores declare health information: optional, linked, app functionality only.

## Release rule

Analytics entries apply to every build that carries `EXPO_PUBLIC_POSTHOG_KEY`
(see ADR 0027). Submit the updated declarations before releasing such a build.
