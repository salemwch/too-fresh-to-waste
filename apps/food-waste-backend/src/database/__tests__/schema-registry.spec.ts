import mongoose, { type Schema } from 'mongoose';

import { registerAllModels } from '../schema-registry';

/**
 * The registry takes every exported `<Name>Schema` in a `*.schema.ts` file for
 * a collection. A schema embedded in another document (a subdocument such as a
 * day's alert or an offer's item) is not one: exported, it was listed by the
 * index scripts as an empty collection ("dayalerts", "dayfailures"). Such a
 * schema stays private to its file.
 */
describe('schema registry', () => {
  const conn = mongoose.createConnection();
  const models = registerAllModels(conn);

  afterAll(async () => {
    await conn.close();
  });

  it('finds the collections', () => {
    expect(models.length).toBeGreaterThan(0);
  });

  it('registers no subdocument schema as a collection', () => {
    const embedded = new Set<Schema>(
      models.flatMap(({ schema }) => schema.childSchemas.map(child => child.schema)),
    );

    const listedButEmbedded = models
      .filter(({ schema }) => embedded.has(schema))
      .map(({ modelName, sourceFile }) => `${modelName} (${sourceFile})`);

    expect(listedButEmbedded).toEqual([]);
  });
});
