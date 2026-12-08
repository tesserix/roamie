const preset = require('jest-expo/jest-preset');

module.exports = {
  preset: 'jest-expo',
  testTimeout: 15000,
  setupFilesAfterEnv: ['<rootDir>/test/setup.ts'],
  transformIgnorePatterns: preset.transformIgnorePatterns.map((pattern) =>
    pattern.replace('(?!', '(?!(?:query-string|decode-uri-component|filter-obj|split-on-first)/|'),
  ),
};
