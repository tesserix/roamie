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
