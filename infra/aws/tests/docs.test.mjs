import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';

const source = readFileSync(new URL('../../../services/api/docs/init.js', import.meta.url), 'utf8');
async function run(ok, provider) {
  const result = { events: [], status: { textContent: '' } };
  await runInNewContext(source, {
    window: { location: { origin: 'https://dev-roamie-api.tesserix.app' } },
    document: { getElementById: () => result.status },
    fetch: async () => {
      result.events.push('configuration');
      return { ok, json: async () => ({ provider, browserClientId: '123', projectId: '456', organizationId: '789', providers: { google: '987' } }) };
    },
    SwaggerUIBundle: options => {
      result.events.push('specification');
      result.options = options;
      return { initOAuth: options => { result.oauth = options; } };
    },
  });
  return result;
}
test('docs load configuration before requesting the spec to respect the small Lambda concurrency cap', async () => {
  const result = await run(true);
  assert.deepEqual(result.events, ['configuration', 'specification']);
  assert.equal(result.options.persistAuthorization, false);
  assert.equal(result.options.queryConfigEnabled, false);
  assert.equal(result.oauth.usePkceWithAuthorizationCodeGrant, true);
  assert.equal(result.oauth.clientId, '123');
  assert(result.oauth.scopes.includes('urn:zitadel:iam:org:idp:id:987'));
});
test('docs remain readable when browser sign-in is unavailable', async () => {
  const result = await run(false);
  assert(result.options);
  assert.equal(result.oauth, undefined);
  assert.match(result.status.textContent, /temporarily unavailable/);
});

test('Cognito browser login uses PKCE and Google without Zitadel scopes', async () => {
  const result = await run(true, 'cognito');
  assert.deepEqual(Array.from(result.oauth.scopes), ['openid','email','profile']);
  assert.equal(result.oauth.additionalQueryStringParams.identity_provider,'Google');
  assert.equal(result.oauth.usePkceWithAuthorizationCodeGrant,true);
});
