import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { spawnSync } from 'node:child_process';

const mobile = createRequire(new URL('../package.json', import.meta.url));
const router = createRequire(mobile.resolve('expo-router/package.json'));
const imported = router('query-string');
const query = imported.default ?? imported;

test('router query parsing preserves encoded OAuth code and state', () => {
  const values = query.parse('?code=a%2Fb%2B%3D&state=safe%20%CF%80');
  assert.deepEqual({ ...values }, { code: 'a/b+=', state: 'safe π' });
  assert.equal(query.stringify(values), 'code=a%2Fb%2B%3D&state=safe%20%CF%80');
});

test('router query parsing preserves repeated values and missing parameters', () => {
  assert.deepEqual({ ...query.parse('trip=one&trip=two&empty=&flag') }, {
    trip: ['one', 'two'], empty: '', flag: null,
  });
});

test('router query parsing keeps malformed encoded input bounded and recoverable', () => {
  const packagePath = new URL('../package.json', import.meta.url).pathname;
  const script = `const {createRequire}=require('node:module');
    const mobile=createRequire(${JSON.stringify(packagePath)});
    const router=createRequire(mobile.resolve('expo-router/package.json'));
    const imported=router('query-string');const query=imported.default??imported;
    const input='%E0%A4'.repeat(2000);const state=query.parse('state='+input).state;
    if(typeof state!=='string'||state.length>input.length)process.exit(2);`;
  const result = spawnSync(process.execPath, ['-e', script], { timeout: 3000, encoding: 'utf8' });
  assert.equal(result.status, 0, result.error?.message ?? result.stderr);
});
