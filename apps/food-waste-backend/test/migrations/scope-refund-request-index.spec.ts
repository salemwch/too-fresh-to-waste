import { databaseNameOf } from '../../scripts/migrations/scope-refund-request-index';

describe('scope-refund-request-index target', () => {
  describe('databaseNameOf', () => {
    it.each([
      [
        'mongodb+srv://ops:examplepass@cluster0.example.com/toofreshtowaste?retryWrites=true',
        'toofreshtowaste',
      ],
      ['mongodb://127.0.0.1:27017/index_gate?replicaSet=rs0&directConnection=true', 'index_gate'],
      ['mongodb://db1.example.com:27017,db2.example.com:27017/app', 'app'],
      ['mongodb://ops:p%40ssword@db.example.com/my%2Ddb', 'my-db'],
    ])('reads the database named in %s', (uri, expected) => {
      expect(databaseNameOf(uri)).toBe(expected);
    });

    // The driver would silently use `test` for each of these, so the migration
    // must see null and refuse rather than run against the wrong database.
    it.each([
      'mongodb+srv://ops:examplepass@cluster0.example.com/?retryWrites=true',
      'mongodb+srv://ops:examplepass@cluster0.example.com',
      'mongodb://127.0.0.1:27017/',
      'mongodb://127.0.0.1:27017',
    ])('returns null when %s names no database', uri => {
      expect(databaseNameOf(uri)).toBeNull();
    });
  });
});
