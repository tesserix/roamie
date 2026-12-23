// Operator-only canary. Never run with a customer session or log payloads.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const origin = 'https://roamie-api.tesserix.app';

export async function verify(token, request = fetch, { extended = false } = {}) {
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
  if (!extended) return results;

  const fixture = name => readFileSync(new URL('../../services/api/testdata/' + name, import.meta.url), 'base64');
  const photo = name => ({ mimeType: 'image/png', data: fixture(name + '.png') });
  const reviewed = v => text(v.source?.ocrJobId) && text(v.source?.decisionModel);
  const purchase = v => v.amountMinor === 10000 && v.currency === 'INR';
  await probe('/v1/auth/audit', 200, true, undefined, v => Array.isArray(v.items));
  await probe('/v1/nearby?lat=19.076&lng=72.8777&kind=food&diet=vegetarian', 200, true, undefined,
    v => v.places.some(p => text(p.id) && text(p.name)));
  await probe('/v1/talk/turn', 200, true, {
    mine: 'en', partner: 'hi', partnerLocked: true,
    audio: { mimeType: 'audio/mp4', data: fixture('speech-en.m4a') },
  }, v => v.detected === 'en' && v.target === 'hi' && /station/i.test(v.transcript) && hindi(v));
  await probe('/v1/talk/speech', 200, true, { text: 'नमस्ते', language: 'hi', voice: 'female' }, v => {
    if (v.mimeType !== 'audio/wav' || !text(v.data)) return false;
    const wav = Buffer.from(v.data, 'base64');
    return wav.length > 44 && wav.toString('ascii', 0, 4) === 'RIFF' && wav.toString('ascii', 8, 12) === 'WAVE';
  });
  const day = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);
  await probe('/v1/trips/plan', 200, true, {
    title: 'Test day', destination: 'Mumbai, India', startDate: day, endDate: day,
    currency: 'INR', budgetMinor: 500000, diet: 'vegetarian', interests: 'Museums', travellers: 1,
  }, v => v.days.length === 1 && v.days[0].stops.some(stop => text(stop.place?.id)));
  // Missing trip identity must be rejected before any real profile or agent work.
  await probe('/v1/trip-manager', 400, true, { profile: {}, specialist: 'weather', request: {} },
    v => v.error === 'invalid');
  await probe('/v1/signs/translate', 200, true, { ...photo('sign'), to: 'hi' },
    v => text(v.ocrJobId) && text(v.review?.model) && v.lines.some(hindi));
  await probe('/v1/receipts/extract', 200, true, { ...photo('receipt'), localCurrency: 'INR' },
    v => reviewed(v) && purchase(v));
  await probe('/v1/statements/extract', 200, true, { ...photo('statement'), from: '2026-12-20', to: '2026-12-24' },
    v => reviewed(v) && v.transactions.length === 1 && purchase(v.transactions[0]));
  await probe('/v1/memories/capabilities', 200, true, {}, v => v.editorVersion >= 1 && v.maxAudioBytes > 0);
  return results;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.stdin.isTTY) throw new Error('Pipe a short-lived test account access token on stdin.');
  let input = '';
  for await (const chunk of process.stdin) input += chunk;
  const token = input.trim();
  if (!token || /\s/.test(token)) throw new Error('Expected one test account access token.');
  const results = await verify(token, fetch, { extended: process.argv.includes('--extended') });
  console.table(results);
  if (!results.every(r => r.pass)) process.exitCode = 1;
}
