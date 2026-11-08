import { offerCopiesOf } from '../order-item-copies.util';

/**
 * What an order line copies from its offer at creation. Proved end to end in
 * `orders/__tests__/order-item-offer-copy.integration.spec.ts`.
 */
describe('offerCopiesOf', () => {
  it('copies the first image and the weight', () => {
    expect(
      offerCopiesOf({
        images: ['https://img.test/a.jpg', 'https://img.test/b.jpg'],
        estimatedWeight: '2 kg',
      }),
    ).toEqual({ offerImage: 'https://img.test/a.jpg', estimatedWeight: '2 kg' });
  });

  it.each([
    ['no images field', {}],
    ['an empty list', { images: [] }],
    ['an empty first image', { images: ['', 'https://img.test/b.jpg'] }],
    ['a first image that is not a string', { images: [42] }],
    ['images that are not a list', { images: 'https://img.test/a.jpg' }],
  ])('copies no image for %s', (_name, offer) => {
    expect(offerCopiesOf(offer)).not.toHaveProperty('offerImage');
  });

  it.each([
    ['no weight', {}],
    ['a null weight', { estimatedWeight: null }],
    ['a weight that is not a string', { estimatedWeight: 2 }],
  ])('always copies the weight, empty for %s', (_name, offer) => {
    expect(offerCopiesOf(offer)).toEqual({ estimatedWeight: '' });
  });

  it('an empty weight stays empty', () => {
    expect(offerCopiesOf({ estimatedWeight: '' })).toEqual({ estimatedWeight: '' });
  });
});
