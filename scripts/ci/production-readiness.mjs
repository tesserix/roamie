// Operator-only canary. Never run with a customer session or log payloads.
import { pathToFileURL } from 'node:url';

const origin = 'https://roamie-api.tesserix.app';

export async function verify(token, request = fetch) {
  const results = [];
  async function probe(path, expected, authenticated = false, body, valid = () => true) {
    const headers = { Accept: 'application/json' };
    if (authenticated) headers.Authorization = 'Bearer ' + token;
    if (body) headers['Content-Type'] = 'application/json';
    let status = 0, pass = false;
    try {
      const response = await request(origin + path, {
        headers, redirect: 'error', signal: AbortSignal.timeout(35000),
        method: body ? 'POST' : 'GET', body: JSON.stringify(body),
      });
      status = response.status;
      pass = status === expected && (!authenticated || valid(await response.json()));
    } catch {
      // Keep provider errors, credentials, and all response bodies out of reporting.
    }
    results.push({ path, authenticated, status, pass });
  }
  await probe('/v1/auth/me', 401);
  await probe('/healthz', 404);
  await probe('/internal/v1/travel/nearby', 404);
  if (!token || results.some(r => !r.pass)) return results;
  const text = value => typeof value === 'string' && value.trim().length > 0;
  await probe('/v1/auth/me', 200, true, undefined, value => text(value.sub));
  if (!results.at(-1).pass) return results;
  await probe('/v1/reference/trip-styles', 200, true, undefined,
    styles => Array.isArray(styles) && styles.length > 0 && styles.every(style => text(style.code) && text(style.label)));
  await probe('/v1/groups', 200, true, undefined,
    value => Array.isArray(value.groups) && Array.isArray(value.invitations));
  await probe('/v1/fx?base=AUD', 200, true, undefined,
    value => value.base === 'AUD' && Number.isFinite(value.rates.INR) && value.rates.INR > 0);
  await probe('/v1/destinations/search', 200, true, { query: 'Mumbai' },
    places => Array.isArray(places) && places.some(place => text(place.placeId) && text(place.name) && place.countryCode === 'IN'));
  const hindi = value => /[\u0900-\u097f]/u.test(value.translation);
  await probe('/v1/translate/text', 200, true, { from: 'en', to: 'hi', text: 'Where is the train station?' }, hindi);
  await probe('/v1/talk/turn', 200, true, { mine: 'en', partner: 'hi', text: 'How much is a train ticket?' },
    value => value.target === 'hi' && value.decisionModel === 'vertex-chat' && hindi(value));
  return results;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.stdin.isTTY) throw new Error('Pipe a short-lived test account access token on stdin.');
  let input = '';
  for await (const chunk of process.stdin) input += chunk;
  const token = input.trim();
  if (!token || /\s/.test(token)) throw new Error('Expected one test account access token.');
  const results = await verify(token);
  console.table(results);
  if (!results.every(r => r.pass)) process.exitCode = 1;
}
