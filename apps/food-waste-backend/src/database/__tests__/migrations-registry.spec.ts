/**
 * The migrations registry is the one list the release step runs. A migration
 * file that is written but not listed would never run, silently; ids that
 * repeat or go backwards would run in the wrong order or be skipped as
 * "already applied". This keeps the folder and the list in step.
 */
import { readdirSync } from 'fs';
import { join } from 'path';

import { MIGRATIONS } from '../migrations';

const ID_FORMAT = /^\d{8}-\d{2}-[a-z0-9]+(?:-[a-z0-9]+)*$/;
const NOT_MIGRATIONS = new Set(['index.ts', 'migration.ts']);

describe('migrations registry', () => {
  const files = readdirSync(join(__dirname, '..', 'migrations'))
    .filter(name => name.endsWith('.ts') && !NOT_MIGRATIONS.has(name))
    .map(name => name.replace(/\.ts$/, ''));
  const ids = MIGRATIONS.map(m => m.id);

  it('lists every migration file, under the id its file is named after', () => {
    expect([...ids].sort()).toEqual([...files].sort());
  });

  it('names ids YYYYMMDD-NN-kebab-name', () => {
    for (const id of ids) {
      expect(id).toMatch(ID_FORMAT);
    }
  });

  it('has no repeated id', () => {
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('runs them in id order', () => {
    expect(ids).toEqual([...ids].sort());
  });

  it('gives every migration a description for the release log', () => {
    for (const m of MIGRATIONS) {
      expect(m.description.trim()).not.toBe('');
    }
  });
});
