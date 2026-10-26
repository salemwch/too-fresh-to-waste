#!/usr/bin/env node
// Copies stdin to stdout with every secret replaced by `***`.
//
//   MASK_SECRETS="$(printf '%s\n' "$PASSWORD" "$ENCODED")" some-command | node scripts/mask-stream.mjs
//
// The secrets come from MASK_SECRETS (one per line), not from argv, so they
// never appear in a process list. They are matched as fixed strings: a
// credential may hold `. * ( ) ' ! ~`, which `encodeURIComponent` leaves as
// they are and a sed or RegExp pattern would read as syntax, so the literal
// value went through unmasked. Output is masked line by line, and a secret
// holds no newline, so a chunk boundary can never split one.
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

/**
 * The secrets to mask: blank entries dropped, the longest first, so a secret
 * that contains another (an encoded password containing the raw one) is
 * masked whole rather than leaving its remainder in the output.
 * @param {string | undefined} raw - MASK_SECRETS
 * @returns {string[]}
 */
export function parseSecrets(raw) {
  return [...new Set((raw ?? '').split(/\r?\n/).filter(s => s !== ''))].sort(
    (a, b) => b.length - a.length,
  );
}

/**
 * @param {string} line
 * @param {string[]} secrets - from `parseSecrets`
 * @returns {string}
 */
export function maskLine(line, secrets) {
  let out = line;
  for (const secret of secrets) out = out.split(secret).join('***');
  return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const secrets = parseSecrets(process.env.MASK_SECRETS);
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  lines.on('line', line => process.stdout.write(`${maskLine(line, secrets)}\n`));
}
