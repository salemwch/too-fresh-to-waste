import {
  customerPinOf,
  distanceMeters,
  fromGeoPoint,
  storePointOf,
  toGeoPoint,
} from './driver-location.util';

const STORE = { lat: 36.8, lng: 10.19 };

describe('driver-location.util', () => {
  describe('toGeoPoint / fromGeoPoint', () => {
    it('stores [lng, lat] and reads it back as { lat, lng }', () => {
      const point = toGeoPoint(STORE);

      expect(point).toEqual({ type: 'Point', coordinates: [10.19, 36.8] });
      expect(fromGeoPoint(point)).toEqual(STORE);
    });

    it.each<[string, { lat: number; lng: number }]>([
      ['the north pole', { lat: 90, lng: 0 }],
      ['the south pole', { lat: -90, lng: 0 }],
      ['the antimeridian east', { lat: 0, lng: 180 }],
      ['the antimeridian west', { lat: 0, lng: -180 }],
    ])('keeps a point exactly on the edge of the range (%s)', (_label, point) => {
      expect(fromGeoPoint(toGeoPoint(point))).toEqual(point);
    });

    it.each<[string, { coordinates?: unknown } | null | undefined]>([
      ['no point', undefined],
      ['null', null],
      ['no coordinates', {}],
      ['one coordinate', { coordinates: [10.19] }],
      ['three coordinates', { coordinates: [10.19, 36.8, 12] }],
      ['coordinates that are not an array', { coordinates: '10.19,36.8' }],
      ['a latitude past 90', { coordinates: [10.19, 90.5] }],
      ['a latitude past -90', { coordinates: [10.19, -90.5] }],
      ['a longitude past 180', { coordinates: [180.5, 36.8] }],
      ['a longitude past -180', { coordinates: [-180.5, 36.8] }],
      ['a string latitude', { coordinates: [10.19, '36.8'] }],
      ['a string longitude', { coordinates: ['10.19', 36.8] }],
      ['a null latitude', { coordinates: [10.19, null] }],
      ['NaN', { coordinates: [Number.NaN, 36.8] }],
      ['Infinity', { coordinates: [10.19, Number.POSITIVE_INFINITY] }],
    ])('reads %s as null, never a made-up point', (_label, stored) => {
      expect(fromGeoPoint(stored)).toBeNull();
    });
  });

  describe('customerPinOf', () => {
    it('reads the checkout pin as { lat, lng }', () => {
      expect(
        customerPinOf({ deliveryAddress: { coordinates: { lat: 36.81, lng: 10.18 } } }),
      ).toEqual({ lat: 36.81, lng: 10.18 });
    });

    it.each<[string, Parameters<typeof customerPinOf>[0]]>([
      ['no address', {}],
      ['no pin', { deliveryAddress: { coordinates: null } }],
      ['a pin with no longitude', { deliveryAddress: { coordinates: { lat: 36.81 } } }],
      ['a pin out of range', { deliveryAddress: { coordinates: { lat: 91, lng: 10.18 } } }],
    ])('is null with %s', (_label, order) => {
      expect(customerPinOf(order)).toBeNull();
    });
  });

  describe('storePointOf', () => {
    it("reads the order's store snapshot, GeoJSON [lng, lat]", () => {
      expect(
        storePointOf({ establishmentAddress: { coordinates: { coordinates: [10.19, 36.8] } } }),
      ).toEqual(STORE);
    });

    it('is null when the order has no store position', () => {
      expect(storePointOf({ establishmentAddress: null })).toBeNull();
    });
  });

  describe('distanceMeters', () => {
    it('is whole metres', () => {
      expect(distanceMeters(STORE, { lat: 36.81, lng: 10.18 })).toBe(1424);
    });

    it('is 0 on the same point', () => {
      expect(distanceMeters(STORE, STORE)).toBe(0);
    });

    it.each<[string, { lat: number; lng: number } | null, { lat: number; lng: number } | null]>([
      ['the first point is unknown', null, STORE],
      ['the second point is unknown', STORE, null],
    ])('is null, not 0, when %s', (_label, from, to) => {
      expect(distanceMeters(from, to)).toBeNull();
    });
  });
});
