import assert from 'node:assert/strict';
import test from 'node:test';
import { submissionConfig, finishedIosBuild } from './testflight.mjs';

test('TestFlight requires main and the real numeric App Store Connect ID', () => {
  const config = { build: { production: { distribution: 'store', autoIncrement: true } } };
  assert.throws(() => submissionConfig(config, '', 'refs/heads/main'), /App Store Connect/);
  assert.throws(() => submissionConfig(config, '1234567890', 'refs/heads/feature'), /main/);
  assert.deepEqual(submissionConfig(config, '1234567890', 'refs/heads/main').submit.production.ios, { ascAppId: '1234567890' });
});

test('submission uses only the exact completed iOS build from this run', () => {
  const build = { id: '123e4567-e89b-42d3-a456-426614174000', platform: 'IOS', status: 'FINISHED' };
  assert.equal(finishedIosBuild([build]), build.id);
  for (const value of [[], [build, build], [{ ...build, status: 'ERRORED' }], [{ ...build, platform: 'ANDROID' }]]) {
    assert.throws(() => finishedIosBuild(value), /completed iOS build/);
  }
});

test('TestFlight uses Apple and Google with store signing and leaves release unchanged', () => {
  const production = { distribution: 'store', autoIncrement: true, env: { EXPO_PUBLIC_AUTH_ENABLED: 'true' } };
  const result = submissionConfig({ build: { production } }, '1234567890', 'refs/heads/main');
  assert.deepEqual(result.build.testflight, {
    extends: 'production', env: { EXPO_PUBLIC_GOOGLE_PREVIEW: 'false' },
  });
  assert.equal(result.build.production.env.EXPO_PUBLIC_GOOGLE_PREVIEW, undefined);
});

test('local TestFlight archives stay on the main-only ephemeral macOS runner', async () => {
  const { readFileSync } = await import('node:fs');
  const workflow = readFileSync(new URL('../../.github/workflows/testflight.yml', import.meta.url), 'utf8');
  assert.match(workflow, /github.ref == 'refs\/heads\/main' && github.repository == 'tesserix\/roamie'/);
  assert.match(workflow, /runs-on: macos-26/);
  assert.match(workflow, /build --platform ios --profile testflight --local --non-interactive --output "\$ipa"/);
  assert.match(workflow, /submit --platform ios --profile production --path "\$ipa" --non-interactive --wait/);
  assert.doesNotMatch(workflow, /upload-artifact|--latest|--auto-submit|--submit-for-review/);
});
