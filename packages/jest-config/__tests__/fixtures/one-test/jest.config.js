'use strict';

// One passing test, with the floor taken from the environment so the test
// that drives this fixture can put the run on either side of it.
module.exports = {
  rootDir: __dirname,
  testEnvironment: 'node',
  testMatch: ['<rootDir>/sample.check.js'],
  transform: {},
  watchman: false,
  reporters: [
    'default',
    [
      require.resolve('../../../min-tests-reporter.js'),
      { minPassedTests: Number(process.env.MIN_PASSED_TESTS) },
    ],
  ],
};
