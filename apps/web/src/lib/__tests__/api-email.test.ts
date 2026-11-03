/**
 * `isApiEmail` against the backend's own `@IsEmail()`. Every expected value
 * in this table was produced by running class-validator's `isEmail` (on
 * validator 13.15.26, the version the backend resolves) on the same input,
 * 2026-11-03, so a row that disagrees is a form that would either block an
 * address the API takes or send one it refuses.
 */
import { isApiEmail } from '../api-email';

const ACCEPTED = [
  'contact@ennasr.tn',
  'Name.Surname+tag@sub.example.com',
  // Characters a narrower regex (zod's) refuses, and the API takes.
  'user!x@ex.tn',
  "o'brien@ex.tn",
  'sami@société.tn',
  'أحمد@example.com',
  '"quoted user"@ex.tn',
  '""@ex.tn',
  'name@EX.TN',
  'user@sub-domain.example.tn',
  'name@ex.xn--p1ai',
  // Exactly at each limit.
  `${'x'.repeat(64)}@ex.tn`,
  `${'é'.repeat(32)}@ex.tn`, // 64 bytes
  `a@${'b'.repeat(63)}.tn`,
  // 254 characters in all, every part within its own limit.
  `${'x'.repeat(64)}@${'a'.repeat(63)}.${'b'.repeat(63)}.${'c'.repeat(58)}.tn`,
];

const REFUSED = [
  '',
  'name@company', // no top-level domain
  'name@localhost',
  'a b@ex.tn',
  '@ex.tn',
  'name@',
  'name@@ex.tn',
  'name@ex..tn',
  'name@-ex.tn',
  'user@ex.tn-',
  'name@ex.t', // one-letter TLD
  'name@ex.123', // numeric TLD
  'name@ex_x.tn',
  '.name@ex.tn',
  'name.@ex.tn',
  'na..me@ex.tn',
  'name@ex.tn.',
  'Name <name@ex.tn>', // display names are off
  'name@[127.0.0.1]', // IP domains are off
  'name@127.0.0.1',
  '  name@ex.tn', // untrimmed
  'name@ex.tn ',
  'name@ｅx.tn', // full-width letter
  '"a"b"@ex.tn',
  // One past each limit.
  `${'x'.repeat(65)}@ex.tn`,
  `${'é'.repeat(33)}@ex.tn`, // 66 bytes
  `a@${'b'.repeat(64)}.tn`,
  `a@b.c${'o'.repeat(250)}`, // 255 characters
  // 255 characters in all, though every part is within its own limit.
  `${'x'.repeat(64)}@${'a'.repeat(63)}.${'b'.repeat(63)}.${'c'.repeat(59)}.tn`,
];

it.each(ACCEPTED)('accepts %s, as the API does', address => {
  expect(isApiEmail(address)).toBe(true);
});

it.each(REFUSED)('refuses %s, as the API does', address => {
  expect(isApiEmail(address)).toBe(false);
});
