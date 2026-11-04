import { UpdateOfferSchema } from '../offer.schemas';

/**
 * An offer stays at the point it was created at. The backend refuses
 * `establishmentId` on an update (UpdateOfferDto, 400); the shared schema the
 * apps validate with must not offer the field either, or a form built on it
 * sends a body the server rejects.
 */
describe('UpdateOfferSchema', () => {
  it('has no establishmentId field', () => {
    expect(Object.keys(UpdateOfferSchema.shape)).not.toContain('establishmentId');
  });

  it('drops an establishmentId sent with an update', () => {
    const parsed = UpdateOfferSchema.parse({ title: 'Panier du soir', establishmentId: 'abc' });

    expect(parsed).toEqual(expect.objectContaining({ title: 'Panier du soir' }));
    expect(parsed).not.toHaveProperty('establishmentId');
  });

  it('keeps every other field optional and the status', () => {
    expect(UpdateOfferSchema.safeParse({}).success).toBe(true);
    expect(UpdateOfferSchema.safeParse({ status: 'nope' }).success).toBe(false);
  });
});
