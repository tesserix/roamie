import { test } from 'node:test';
import assert from 'node:assert/strict';
import { verify } from './production-readiness.mjs';

test('probe locks the production origin, disables redirects and never sends credentials for denial checks', async () => {
  const calls = [];
  const results = await verify('synthetic', async (url, options) => {
    assert.equal(new URL(url).origin, 'https://roamie-api.tesserix.app');
    assert.equal(options.redirect, 'error');
    calls.push(options);
    if (options.headers.Authorization) {
      assert.equal(options.headers.Authorization, 'Bearer synthetic');
      return Response.json({ translation: 'hello' });
    }
    return new Response(null, { status: url.includes('/v1/auth/me') ? 401 : 404 });
  });
  assert.ok(calls.some(call => !call.headers.Authorization));
  assert.ok(calls.some(call => call.headers.Authorization));
  assert.ok(results.some(result => !result.pass));
  assert.ok(!JSON.stringify(results).includes('synthetic'));
});

test('anonymous access and network failures fail closed before credentials are sent', async () => {
  for (const fail of [() => Response.json({}), () => { throw Error('sensitive'); }]) {
    let sent = false;
    const results = await verify('synthetic', async (_, options) => {
      sent ||= Boolean(options.headers.Authorization);
      return fail();
    });
    assert.equal(sent, false);
    assert.equal(results.every(r => r.pass), false);
    assert.ok(!JSON.stringify(results).includes('sensitive'));
  }
});

const responses = {
  '/v1/auth/me': { sub: 'test-traveller' },
  '/v1/reference/trip-styles': [{ code: 'food', label: 'Food' }],
  '/v1/groups': { groups: [], invitations: [] },
  '/v1/fx?base=AUD': { base: 'AUD', rates: { INR: 55 } },
  '/v1/destinations/search': [{ placeId: 'test-place', name: 'Mumbai', countryCode: 'IN' }],
  '/v1/translate/text': { translation: 'नमस्ते' },
  '/v1/talk/turn': { translation: 'नमस्ते', target: 'hi', decisionModel: 'vertex-chat' },
};

function fixture(overrides = {}) {
  return async (url, options) => {
    const path = url.slice(new URL(url).origin.length);
    if (!options.headers.Authorization) return new Response(null, { status: path.startsWith('/v1/') ? 401 : 404 });
    return Response.json(overrides[path] ?? responses[path] ?? {});
  };
}

test('the signed canary exercises every expected feature and rejects unusable HTTP 200 responses', async () => {
  const results = await verify('synthetic', fixture());
  assert.deepEqual(results.filter(r => r.authenticated && r.pass).map(r => r.path), Object.keys(responses));
  for (const [path, invalid] of Object.entries({
    '/v1/reference/trip-styles': [],
    '/v1/groups': { groups: [] },
    '/v1/fx?base=AUD': { base: 'AUD', rates: { INR: -1 } },
    '/v1/destinations/search': [{ name: 'Mumbai' }],
  })) {
    const probes = await verify('synthetic', fixture({ [path]: invalid }));
    assert.equal(probes.find(r => r.path === path && r.authenticated)?.pass, false, path);
  }
});

test('a rejected identity stops the canary before any provider requests', async () => {
  const results = await verify('synthetic', fixture({ '/v1/auth/me': { sub: '' } }));
  assert.deepEqual(results.filter(r => r.authenticated).map(r => r.path), ['/v1/auth/me']);
  assert.equal(results.at(-1).pass, false);
});

test('extended checks catch unavailable media and require reviewed, correctly priced documents', async () => {
  const source = { ocrJobId: 'job', decisionModel: 'reviewer' };
  const purchase = { currency: 'INR', amountMinor: 10000, source };
  const audio = Buffer.alloc(48);
  audio.write('RIFF');
  audio.write('WAVE', 8);
  const checks = {
    '/v1/auth/audit': { items: [] },
    '/v1/nearby?lat=19.076&lng=72.8777&kind=food&diet=vegetarian': { places: [{ id: 'place', name: 'Cafe' }] },
    '/v1/talk/speech': { mimeType: 'audio/wav', data: audio.toString('base64') },
    '/v1/trips/plan': { days: [{ stops: [{ place: { id: 'place' } }] }] },
    '/v1/signs/translate': { lines: [{ translation: 'स्टेशन' }], ocrJobId: 'job', review: { model: 'reviewer' } },
    '/v1/receipts/extract': purchase,
    '/v1/statements/extract': { transactions: [purchase], source },
    '/v1/memories/capabilities': { editorVersion: 1, maxAudioBytes: 3000000 },
  };
  const run = async overrides => verify('synthetic', async (url, options) => {
    if (url.endsWith('/talk/turn') && JSON.parse(options.body).audio) {
      return Response.json({ ...responses['/v1/talk/turn'], detected: 'en', transcript: 'How do I get to the station?' });
    }
    if (url.endsWith('/trip-manager')) return Response.json({ error: 'invalid' }, { status: 400 });
    return fixture({ ...checks, ...overrides })(url, options);
  }, { extended: true });
  const good = await run({});
  assert.ok(good.every(r => r.pass));
  for (const path of [...Object.keys(checks), '/v1/trip-manager']) assert.ok(good.some(r => r.path === path), path);
  assert.equal(good.filter(r => r.path === '/v1/talk/turn').length, 2);
  const bad = await run({
    '/v1/talk/speech': { mimeType: 'audio/wav', data: 'broken' },
    '/v1/receipts/extract': { ...purchase, amountMinor: 10 },
    '/v1/statements/extract': { transactions: [purchase] },
    '/v1/memories/capabilities': { editorVersion: 0, maxAudioBytes: 0 },
  });
  assert.equal(bad.filter(r => !r.pass).length, 4);
  assert.ok(!JSON.stringify(bad).includes('synthetic'));
});
