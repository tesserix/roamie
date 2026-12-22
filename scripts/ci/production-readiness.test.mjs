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
