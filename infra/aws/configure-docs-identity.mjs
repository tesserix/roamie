import { execFileSync } from 'node:child_process';
import { createSign } from 'node:crypto';
import assert from 'node:assert/strict';

const issuer = 'https://auth.tesserix.app';
const project = '392328861469115174';
const organization = '386377229942128837';
const name = 'Roamie development API docs';
const callback = 'https://dev-roamie-api.tesserix.app/docs/oauth2-redirect.html';
const aws = (...args) => execFileSync('aws', [...args, '--profile', 'tesserix-development', '--region', 'ap-south-1'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
assert.equal(JSON.parse(aws('sts', 'get-caller-identity', '--output', 'json')).Account, '737498657979');
assert.equal(execFileSync('gcloud', ['auth', 'list', '--filter=status:ACTIVE', '--format=value(account)'], { encoding: 'utf8' }).trim(), 'unidevidp@gmail.com');
const key = JSON.parse(execFileSync('gcloud', ['secrets', 'versions', 'access', 'latest', '--secret', 'prod-onboarding-zitadel-machine-key', '--project', 'tesseracthub-480811'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }));
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const now = Math.floor(Date.now() / 1000);
const input = `${encode({ alg: 'RS256', kid: key.keyId })}.${encode({ iss: key.userId, sub: key.userId, aud: issuer, iat: now, exp: now + 300 })}`;
const signature = createSign('RSA-SHA256').update(input).sign(key.key).toString('base64url');
const tokenResponse = await fetch(`${issuer}/oauth/v2/token`, {
  method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'curl/8.0' },
  body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', scope: 'openid urn:zitadel:iam:org:project:id:zitadel:aud', assertion: `${input}.${signature}` }),
});
assert.equal(tokenResponse.status, 200, 'Identity service authentication failed');
const { access_token: token } = await tokenResponse.json();
async function request(path, body) {
  const response = await fetch(`${issuer}/management/v1/${path}`, {
    method: body ? 'POST' : 'GET', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'User-Agent': 'curl/8.0' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  assert(response.ok, `Identity API ${response.status} for ${path}`);
  return response.json();
}
const details = await request(`projects/${project}`);
assert.equal(details.project.details.resourceOwner, organization);
const apps = await request(`projects/${project}/apps/_search`, {});
let app = apps.result?.find(app => app.name === name);
if (!app) {
  const created = await request(`projects/${project}/apps/oidc`, {
    name, redirectUris: [callback], responseTypes: ['OIDC_RESPONSE_TYPE_CODE'],
    grantTypes: ['OIDC_GRANT_TYPE_AUTHORIZATION_CODE'], appType: 'OIDC_APP_TYPE_USER_AGENT',
    authMethodType: 'OIDC_AUTH_METHOD_TYPE_NONE', accessTokenType: 'OIDC_TOKEN_TYPE_JWT',
    postLogoutRedirectUris: ['https://dev-roamie-api.tesserix.app/'],
    additionalOrigins: ['https://dev-roamie-api.tesserix.app'], devMode: false,
  });
  app = (await request(`projects/${project}/apps/${created.appId}`)).app;
}
const config = app.oidcConfig;
assert.deepEqual(config.redirectUris, [callback]);
assert.deepEqual(config.responseTypes, ['OIDC_RESPONSE_TYPE_CODE']);
assert.deepEqual(config.grantTypes, ['OIDC_GRANT_TYPE_AUTHORIZATION_CODE']);
assert.equal(config.appType, 'OIDC_APP_TYPE_USER_AGENT');
assert.equal(config.authMethodType, 'OIDC_AUTH_METHOD_TYPE_NONE');
assert.equal(config.accessTokenType, 'OIDC_TOKEN_TYPE_JWT');
assert.equal(config.devMode ?? false, false);
assert.match(config.clientId, /^\d+$/);
const parameter = '/roamie/development/auth/docs-client-id';
let current;
try { current = JSON.parse(aws('ssm', 'get-parameter', '--name', parameter, '--output', 'json')).Parameter.Value; }
catch (error) { assert(error.stderr?.toString().includes('ParameterNotFound'), 'Could not inspect dev client parameter'); }
if (current) assert.equal(current, config.clientId, 'Refusing to replace a different registered dev client');
else aws('ssm', 'put-parameter', '--name', parameter, '--type', 'String', '--value', config.clientId);
console.log(JSON.stringify({ project, appId: app.id, clientId: config.clientId, callback, parameter }));
