// The output filter of the scripts that read the local MongoDB credentials
// (test-db-local.sh, mutate-changed.sh). If it let a credential through, the
// live password would land in a terminal or an agent transcript, and nothing
// else would notice.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { maskLine, parseSecrets } from '../mask-stream.mjs';

const SCRIPTS = join(dirname(fileURLToPath(import.meta.url)), '..');

function pipe(input, secrets) {
  const result = spawnSync(process.execPath, [join(SCRIPTS, 'mask-stream.mjs')], {
    input,
    env: { ...process.env, MASK_SECRETS: secrets },
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

describe('mask-stream', () => {
  // The characters encodeURIComponent leaves unencoded that a regex reads as syntax.
  for (const password of ['p.ss', 'p*ss', 'p(ss)', "p'ss", 'p!ss', 'p~ss', 'a.*b']) {
    it(`masks a credential holding regex syntax: ${password}`, () => {
      const uri = `mongodb://root:${password}@localhost:27017/admin`;
      assert.equal(
        maskLine(uri, parseSecrets(password)),
        'mongodb://root:***@localhost:27017/admin',
      );
    });
  }

  it('matches the credential literally, not as a pattern', () => {
    assert.equal(maskLine('pass and p.ss', parseSecrets('p.ss')), 'pass and ***');
  });

  it('masks every occurrence on a line', () => {
    assert.equal(maskLine('s3cret s3cret', parseSecrets('s3cret')), '*** ***');
  });

  it('masks a secret that contains another one whole', () => {
    // The encoded password contains the raw one; masking the raw one first
    // would leave "%40" behind.
    const secrets = parseSecrets('pw\npw%40');
    assert.equal(maskLine('x pw%40 y pw', secrets), 'x *** y ***');
  });

  it('ignores blank entries and passes text through when there are no secrets', () => {
    assert.deepEqual(parseSecrets('\n\r\n'), []);
    assert.deepEqual(parseSecrets(undefined), []);
    assert.equal(pipe('line one\nline two\n', ''), 'line one\nline two\n');
  });

  it('masks a stream end to end, across many lines, CRLF included', () => {
    const lines = Array.from({ length: 5000 }, (_, i) => `row ${i} p*ss`).join('\r\n');
    const out = pipe(`${lines}\r\n`, 'p*ss\n');
    assert.ok(!out.includes('p*ss'));
    assert.equal(out.split('\n').filter(Boolean).length, 5000);
    assert.equal(out.split('\n')[0], 'row 0 ***');
  });

  // Wiring, not behaviour: the tests above prove the filter masks; this proves
  // each script still sends its output through it and no longer through sed.
  for (const script of ['test-db-local.sh', 'mutate-changed.sh']) {
    it(`${script} pipes its output through mask-stream`, () => {
      const source = readFileSync(join(SCRIPTS, script), 'utf8');
      assert.match(
        source,
        /\| MASK_SECRETS="\$\{?MASKS[^"]*" node "\$ROOT\/scripts\/mask-stream\.mjs"/,
      );
      assert.match(source, /MASKS=\$\(printf '%s\\n' "\$P" "\$PE"/);
      assert.doesNotMatch(source, /sed -e "s#\$\{?(PE|UE)/);
    });
  }
});
