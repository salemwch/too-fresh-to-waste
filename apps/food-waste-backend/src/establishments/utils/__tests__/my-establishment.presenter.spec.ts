import { EstablishmentStatus } from '../../schemas/establishment.schema';
import { toMyEstablishment } from '../my-establishment.presenter';

/**
 * The shop as `GET /establishments/my-establishment` sends it, without a
 * database. The HTTP spec (`availability/__tests__/shop-pause.integration.spec.ts`)
 * holds the route's answer to the contract, for the owner and the manager.
 */
describe('toMyEstablishment', () => {
  const NOW = new Date('2026-12-02T17:00:00.000Z');
  const ID = '665f1c2b9d3e4a0012345678';
  const base = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
    _id: ID,
    name: 'Shop',
    status: EstablishmentStatus.ACTIVE,
    subscriptionStatus: 'paid',
    subscriptionExpiresAt: new Date('2027-06-01T00:00:00.000Z'),
    ...extra,
  });

  it('a shop with nothing else set: the defaults, and no optional field', () => {
    expect(toMyEstablishment(base({ subscriptionStatus: undefined }), NOW)).toEqual({
      _id: ID,
      name: 'Shop',
      status: EstablishmentStatus.ACTIVE,
      ordersState: expect.objectContaining({ paused: false, pausedAt: null }),
      images: [],
      cuisineTypes: [],
      acceptsReservations: false,
      isVerified: false,
      averageRating: 0,
      totalReviews: 0,
      completedOrders: 0,
      subscriptionStatus: 'trial',
      subscriptionExpiresAt: '2027-06-01T00:00:00.000Z',
    });
  });

  it('reads a document through its own object, and sends none of its internal fields', () => {
    const stored = base({
      ownerId: 'internal',
      owner: { email: 'owner@example.tn', phoneNumber: '+21600000000' },
      googlePlaceId: 'internal',
      tradingStop: { kind: 'unpaid' },
      __v: 3,
    });
    const doc = { toObject: () => stored, secret: 'not this' };

    const sent = toMyEstablishment(doc, NOW) as unknown as Record<string, unknown>;

    for (const key of ['ownerId', 'owner', 'googlePlaceId', 'tradingStop', '__v', 'secret']) {
      expect(sent).not.toHaveProperty(key);
    }
    expect(sent['_id']).toBe(ID);
  });

  it('sends the pause time as an ISO string', () => {
    const at = new Date('2026-12-02T10:00:00.000Z');
    expect(
      toMyEstablishment(base({ ordersPause: { at, by: 'x' } }), NOW).ordersState,
    ).toMatchObject({
      paused: true,
      pausedAt: at.toISOString(),
    });
  });

  it.each<[string, unknown]>([
    ['an unreadable date', 'not a date'],
    ['a number', 42],
    ['nothing', undefined],
  ])('leaves out a trial end that is %s', (_label, trialEndsAt) => {
    expect(toMyEstablishment(base({ trialEndsAt }), NOW)).not.toHaveProperty('trialEndsAt');
  });

  it('keeps a date stored as a string', () => {
    expect(toMyEstablishment(base({ trialEndsAt: '2027-01-15T00:00:00.000Z' }), NOW)).toMatchObject(
      {
        trialEndsAt: '2027-01-15T00:00:00.000Z',
      },
    );
  });

  it.each<[unknown, unknown]>([
    ['suspended', 'suspended'],
    ['paid', 'paid'],
    ['trial', 'trial'],
    ['something else', 'trial'],
  ])('subscription %p is sent as %p', (stored, sent) => {
    expect(toMyEstablishment(base({ subscriptionStatus: stored }), NOW).subscriptionStatus).toBe(
      sent,
    );
  });

  it.each<[unknown, boolean]>([
    ['pro', true],
    ['standard', true],
    ['gold', false],
  ])('a tier %p is sent: %p', (tier, sent) => {
    expect(toMyEstablishment(base({ subscriptionTier: tier }), NOW).subscriptionTier).toBe(
      sent ? tier : undefined,
    );
  });

  it('keeps only strings in the photo and cuisine lists, and only numbers as counters', () => {
    expect(
      toMyEstablishment(
        base({
          images: ['a', 3, null],
          cuisineTypes: 'bakery',
          averageRating: '4',
          totalReviews: 2,
        }),
        NOW,
      ),
    ).toMatchObject({ images: ['a'], cuisineTypes: [], averageRating: 0, totalReviews: 2 });
  });

  it('sends the address without its coordinates, and a day of hours with closed false by default', () => {
    const sent = toMyEstablishment(
      base({
        address: {
          street: '1 Rue',
          city: 'Tunis',
          postalCode: '1000',
          country: 'TN',
          coordinates: {},
        },
        businessHours: { monday: { open: '08:00', close: '19:00' }, tuesday: null },
      }),
      NOW,
    );
    expect(sent.address).toEqual({ street: '1 Rue', city: 'Tunis', postalCode: '1000' });
    expect(sent.businessHours).toEqual({
      monday: { open: '08:00', close: '19:00', closed: false },
    });
  });

  it('sends each uploaded document with its upload time and verification only', () => {
    const sent = toMyEstablishment(
      base({
        legalDocuments: {
          siret: 'internal',
          taxCertificateUrl: 'establishments/x/documents/tax.pdf',
          taxCertificateMetadata: {
            fileName: 'tax.pdf',
            uploadedAt: new Date('2026-11-20T09:00:00.000Z'),
            uploadedBy: 'internal',
            verified: false,
          },
          ownerIdDocumentMetadata: { notes: 'internal' },
        },
      }),
      NOW,
    );
    expect(sent.legalDocuments).toEqual({
      taxCertificateUrl: 'establishments/x/documents/tax.pdf',
      taxCertificateMetadata: { uploadedAt: '2026-11-20T09:00:00.000Z', verified: false },
      ownerIdDocumentMetadata: {},
    });
  });

  it('sends every field the shop set, each under its own name', () => {
    expect(
      toMyEstablishment(
        base({
          description: 'Bread',
          type: 'bakery',
          address: { street: '1 Rue', city: 'Tunis', postalCode: '1000' },
          phoneNumber: '+21671000000',
          email: 'shop@example.tn',
          website: 'https://shop.example.tn',
          images: ['a.jpg'],
          cuisineTypes: ['bakery'],
          businessHours: { sunday: { closed: true } },
          acceptsReservations: true,
          isVerified: true,
          averageRating: 4.5,
          totalReviews: 12,
          completedOrders: 30,
          rejectionReason: 'Blurry licence',
          legalDocuments: { businessLicenseUrl: 'establishments/x/documents/licence.pdf' },
          trialEndsAt: new Date('2027-01-15T00:00:00.000Z'),
          subscriptionTier: 'pro',
        }),
        NOW,
      ),
    ).toEqual({
      _id: ID,
      name: 'Shop',
      status: EstablishmentStatus.ACTIVE,
      ordersState: expect.objectContaining({ paused: false, pausedAt: null }),
      description: 'Bread',
      type: 'bakery',
      address: { street: '1 Rue', city: 'Tunis', postalCode: '1000' },
      phoneNumber: '+21671000000',
      email: 'shop@example.tn',
      website: 'https://shop.example.tn',
      images: ['a.jpg'],
      cuisineTypes: ['bakery'],
      businessHours: { sunday: { closed: true } },
      acceptsReservations: true,
      isVerified: true,
      averageRating: 4.5,
      totalReviews: 12,
      completedOrders: 30,
      rejectionReason: 'Blurry licence',
      legalDocuments: { businessLicenseUrl: 'establishments/x/documents/licence.pdf' },
      trialEndsAt: '2027-01-15T00:00:00.000Z',
      subscriptionStatus: 'paid',
      subscriptionTier: 'pro',
      subscriptionExpiresAt: '2027-06-01T00:00:00.000Z',
    });
  });

  it.each<[string, unknown]>([
    ['text', '1 Rue de Tunis'],
    ['a list', ['1 Rue']],
    ['null', null],
  ])('leaves out an address stored as %s', (_label, address) => {
    expect(toMyEstablishment(base({ address }), NOW)).not.toHaveProperty('address');
  });

  it('leaves out a verification that is not a yes or a no', () => {
    expect(
      toMyEstablishment(
        base({ legalDocuments: { taxCertificateMetadata: { verified: 'yes' } } }),
        NOW,
      ).legalDocuments,
    ).toEqual({ taxCertificateMetadata: {} });
  });

  describe("the public page's address (publicSlug)", () => {
    const SLUG = 'boulangerie-el-menzah-tunis';

    it.each<[string, Record<string, unknown>]>([
      ['a trading shop', {}],
      ['a shop whose subscription lapsed', { subscriptionExpiresAt: new Date('2026-01-01') }],
      [
        'a shop suspended for its subscription',
        { status: EstablishmentStatus.SUSPENDED, tradingStop: { kind: 'subscription' } },
      ],
    ])('is sent for %s: its public page shows', (_what, extra) => {
      expect(toMyEstablishment(base({ publicSlug: SLUG, ...extra }), NOW).publicSlug).toBe(SLUG);
    });

    it.each<[string, Record<string, unknown>]>([
      ['a pending shop', { status: EstablishmentStatus.PENDING }],
      ['a rejected shop', { status: EstablishmentStatus.REJECTED }],
      ['a closed shop', { status: EstablishmentStatus.INACTIVE }],
      ['a deleted shop', { isDeleted: true }],
      [
        'a shop suspended for cause',
        { status: EstablishmentStatus.SUSPENDED, tradingStop: { kind: 'administrative' } },
      ],
      ['an address the page would refuse', { publicSlug: 'Not A Slug' }],
      ['a shop not yet given one', { publicSlug: undefined }],
    ])('is not sent for %s: it has no public page there', (_what, extra) => {
      expect(toMyEstablishment(base({ publicSlug: SLUG, ...extra }), NOW)).not.toHaveProperty(
        'publicSlug',
      );
    });
  });
});
