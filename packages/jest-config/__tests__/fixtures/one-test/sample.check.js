'use strict';

// Named .check.js so no workspace's own Jest or node --test picks it up.
test('one passing test', () => {
  expect(1 + 1).toBe(2);
});
