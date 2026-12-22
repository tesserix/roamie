import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);

test('Xcode plist adapter round-trips native sign-in metadata', () => {
  const plist = createRequire(require.resolve('xcode'))('simple-plist');
  const value = { CFBundleURLTypes: [{ CFBundleURLSchemes: ['roamie'] }] };
  assert.deepEqual(plist.parse(plist.stringify(value)), value);
});

test('Jest DOM adapter parses HTML with its installed parser', () => {
  const { JSDOM } = createRequire(require.resolve('jest-environment-jsdom'))('jsdom');
  const dom = new JSDOM('<button>Sign in</button>');
  assert.equal(dom.window.document.querySelector('button').textContent, 'Sign in');
  dom.window.close();
});
