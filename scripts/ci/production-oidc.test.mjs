import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';

test('only reviewed manual main releases can get production credentials', () => {
  const workflow = readFileSync(new URL('../../.github/workflows/aws-production.yml', import.meta.url), 'utf8');
  assert.match(workflow, /on:\n  workflow_dispatch:/);
  assert.doesNotMatch(workflow, /^  (push|pull_request|pull_request_target|schedule):/m);
  assert.match(workflow, /default: verify/);
  assert.match(workflow, /github.ref == 'refs\/heads\/main'/);
  assert.match(workflow, /environment: production/);
  assert.match(workflow, /role-to-assume: arn:aws:iam::838547582458:role\/roamie-production-deploy/);
  assert.match(workflow, /allowed-account-ids: '838547582458'/);
  assert.match(workflow, /if: inputs.operation == 'deploy'/);
  assert.match(workflow, /--image-uri "\$repository@\$digest"/);
  assert.doesNotMatch(workflow, /secrets\.|iam:PassRole|terraform apply|update-function-configuration/);
});

test('camera-only rollout pins source and refuses a changed API baseline', () => {
  const workflow = readFileSync(new URL('../../.github/workflows/aws-production.yml', import.meta.url), 'utf8');
  assert.ok(workflow.includes("inputs.operation == 'deploy-camera' && 'b989661060830c91ea176722b1f7381f6f2f8015' || inputs.operation == 'deploy-district' && 'f56ee905ce0338a89bfe6271b5a53d671d29070c' || github.sha"));
  assert.ok(workflow.includes("expected=d31e14da0e1115dfa252e21acf78896f2a9f9a61ca487095f0351f3e9942d4fe\n"));
  assert.ok(workflow.includes("== \"deploy-district\" ]]; then expected=ebd7f39f503776d84364fd103b0b92d09303b54d33f6a882a8f0115674467e75; fi"));
  assert.ok(workflow.includes("test \"$baseline\" = \"$expected\""));
  assert.ok(workflow.includes("inputs.operation == 'deploy' || inputs.operation == 'deploy-camera'"));
  assert.ok(workflow.includes("cargo test --locked -p roamie-api"));
});
