# 0028 — Self-service account deletion

Status: accepted 25 December 2026; replaces manual fulfilment in ADR 0017.

`DELETE /v1/auth/account` removes postcards, then records, then the Cognito user.
Each step is repeatable, so a failure is retried by the same request.

- Records are erased by `erase_account`, a definer function limited to the
  signed-in subject; the runtime role gains no delete rights of its own.
- Shared trips keep their ledger; the leaver becomes "Former traveller".
- Audit rows are pseudonymised, the one permitted change to them.
- `erasure_followups` blocks re-creation and lists PostHog removals for support.

Apple sign-in is revoked with a fresh authorisation code from the device, since
Cognito never exposes its Apple tokens. A failed revocation never blocks deletion.

## 30-day grace period

With `afterGracePeriod`, the API only records a row in `scheduled_erasures`.
While it exists the account can sign in, check it, restore it or delete now;
other requests get 403. An EventBridge timer posts to `/events` on the API
function every six hours and erases overdue accounts, retrying failed ones.
`/events` rejects HTTP callers. Requests without the flag, from older app
builds that promise immediate deletion, are still erased at once.

Limits: PostHog removal is manual and group
itinerary free text is not rewritten.
