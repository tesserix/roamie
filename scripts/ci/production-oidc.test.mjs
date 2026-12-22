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
