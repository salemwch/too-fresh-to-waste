import type { UpdateEstablishmentDto } from '../../DTO/update-establishment.dto';
import { establishmentUpdateOf } from '../establishment-update.util';

const update = (body: Record<string, unknown>) =>
  establishmentUpdateOf(body as unknown as UpdateEstablishmentDto);

describe('establishmentUpdateOf: the write of a shop edit', () => {
  it('an empty edit writes nothing', () => {
    expect(update({})).toEqual({});
  });

  it('sets each field sent, and nothing it was not sent', () => {
    expect(update({ name: 'Boulangerie du Lac', acceptsReservations: false })).toEqual({
      $set: { name: 'Boulangerie du Lac', acceptsReservations: false },
    });
  });

  it('a field present as undefined is left out', () => {
    expect(update({ name: undefined, phoneNumber: '+21671000001' })).toEqual({
      $set: { phoneNumber: '+21671000001' },
    });
  });

  it.each(['website', 'email'])('%s sent null or empty is removed, with no empty $set', field => {
    expect(update({ [field]: null })).toEqual({ $unset: { [field]: 1 } });
    expect(update({ [field]: '' })).toEqual({ $unset: { [field]: 1 } });
  });

  it.each([
    ['website', 'https://boulangerie.tn'],
    ['email', 'contact@pain.tn'],
  ])('%s sent with a value replaces it', (field, value) => {
    expect(update({ [field]: value })).toEqual({ $set: { [field]: value } });
  });

  it('each legal detail is its own path: a value sets it, null removes only it', () => {
    expect(update({ legalDocuments: { vatNumber: 'TN-NEW', siret: null } })).toEqual({
      $set: { 'legalDocuments.vatNumber': 'TN-NEW' },
      $unset: { 'legalDocuments.siret': 1 },
    });
  });

  it('sets and removals go together', () => {
    expect(update({ name: 'Le Fournil', website: null, email: 'a@b.tn' })).toEqual({
      $set: { name: 'Le Fournil', email: 'a@b.tn' },
      $unset: { website: 1 },
    });
  });
});
