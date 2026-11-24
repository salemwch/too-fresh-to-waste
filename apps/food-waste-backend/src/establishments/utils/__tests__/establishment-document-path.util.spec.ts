import { releasedDocumentPath } from '../establishment-document-path.util';

/**
 * Which stored value a document write may delete once it is saved. The HTTP
 * cases (replace, remove, legacy URL, another shop's path) are in
 * `establishment-documents-private.integration.spec.ts`; this holds the one
 * case HTTP cannot reach, since every upload gets a new object name.
 */
describe('releasedDocumentPath', () => {
  const id = '507f1f77bcf86cd799439011';
  const path = `establishments/${id}/documents/licence_1_ab.pdf`;

  it('names the private object the write dropped', () => {
    expect(releasedDocumentPath(id, path, `establishments/${id}/documents/new_2_cd.pdf`)).toBe(
      path,
    );
    expect(releasedDocumentPath(id, path, undefined)).toBe(path);
  });

  it('never names the object the field still holds', () => {
    expect(releasedDocumentPath(id, path, path)).toBeNull();
  });

  it.each<[string, unknown]>([
    ['nothing stored', undefined],
    ['a legacy public URL', `https://x.supabase.co/storage/v1/object/public/uploads/${path}`],
    ['another establishment', 'establishments/507f1f77bcf86cd799439012/documents/a.pdf'],
  ])('names nothing for %s', (_label, previous) => {
    expect(releasedDocumentPath(id, previous, undefined)).toBeNull();
  });
});
