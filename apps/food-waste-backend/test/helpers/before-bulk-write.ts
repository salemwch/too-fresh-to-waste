import type { mongo } from 'mongoose';

/**
 * `db` with `hook(n)` awaited before the n-th `bulkWrite` on `collectionName`
 * (from 1): a write that fails, or a change made between a batch read and its
 * write. For migrations and release steps that read a batch, then write it.
 */
export function beforeEachBulkWrite(
  db: mongo.Db,
  hook: (call: number) => void | Promise<void>,
  collectionName = 'orders',
): mongo.Db {
  let calls = 0;
  return new Proxy(db, {
    get(target, key, receiver) {
      if (key !== 'collection') {
        return Reflect.get(target, key, receiver) as unknown;
      }
      return (name: string) => {
        const collection = target.collection(name);
        if (name !== collectionName) {
          return collection;
        }
        return new Proxy(collection, {
          get(c, k, r) {
            if (k === 'bulkWrite') {
              return async (...args: Parameters<typeof collection.bulkWrite>) => {
                calls += 1;
                await hook(calls);
                const result = await c.bulkWrite(...args);
                return result;
              };
            }
            const value = Reflect.get(c, k, r) as unknown;
            return typeof value === 'function' ? (value as () => unknown).bind(c) : value;
          },
        });
      };
    },
  });
}
