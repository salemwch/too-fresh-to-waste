/**
 * DistanceCalculator measures with the backend's one haversine
 * (`common/utils/geo.util.ts`). It speaks `{ latitude, longitude }` and GeoJSON
 * `[lng, lat]`, the haversine `{ lat, lng }`: the order between the three is
 * where a swap would go unnoticed, so the distances below are chosen to differ
 * when it happens (away from the equator a degree of longitude is shorter than
 * a degree of latitude).
 */
import { EARTH_RADIUS_KM } from '../../common/utils/geo.util';
import { DistanceUnit } from '../interfaces/geolocation.interface';

import { DistanceCalculator } from './distance.util';

import type { GeoCoordinate } from '../interfaces/geolocation.interface';

/** One degree of arc on the mean Earth radius, in km. */
const KM_PER_DEGREE = (EARTH_RADIUS_KM * Math.PI) / 180;
const TUNIS: GeoCoordinate = { latitude: 36.8065, longitude: 10.1815 };
const ORIGIN: GeoCoordinate = { latitude: 0, longitude: 0 };

const at = (latitude: number, longitude: number): GeoCoordinate => ({ latitude, longitude });

describe('DistanceCalculator.calculateDistance', () => {
  it('measures one degree along the equator as one degree of arc', () => {
    const distance = DistanceCalculator.calculateDistance(ORIGIN, at(0, 1));

    expect(distance.value).toBeCloseTo(KM_PER_DEGREE, 6);
    expect(distance.unit).toBe(DistanceUnit.KILOMETERS);
  });

  it('reads latitude and longitude in their own places', () => {
    const north = DistanceCalculator.calculateDistance(
      TUNIS,
      at(TUNIS.latitude + 1, TUNIS.longitude),
    );
    const east = DistanceCalculator.calculateDistance(
      TUNIS,
      at(TUNIS.latitude, TUNIS.longitude + 1),
    );

    expect(north.value).toBeCloseTo(KM_PER_DEGREE, 6);
    // A degree east at 36.8°N is about cos(36.8°) of a degree north.
    expect(east.value).toBeCloseTo(89.04, 1);
  });

  it('is the same both ways', () => {
    const there = DistanceCalculator.calculateDistance(TUNIS, ORIGIN).value;
    const back = DistanceCalculator.calculateDistance(ORIGIN, TUNIS).value;

    expect(there).toBeCloseTo(back, 9);
  });

  it('answers 0 for the same point', () => {
    const distance = DistanceCalculator.calculateDistance(TUNIS, TUNIS, DistanceUnit.METERS);

    expect(distance.value).toBe(0);
    expect(distance.formatted).toBe('0 m');
  });

  it.each([
    [DistanceUnit.METERS, KM_PER_DEGREE * 1000],
    [DistanceUnit.MILES, (KM_PER_DEGREE * 1000) / 1609.344],
  ])('answers in %s when asked', (unit, expected) => {
    const distance = DistanceCalculator.calculateDistance(ORIGIN, at(0, 1), unit);

    expect(distance.value).toBeCloseTo(expected, 4);
    expect(distance.unit).toBe(unit);
  });
});

describe('DistanceCalculator.convertDistance', () => {
  it.each([
    [1, DistanceUnit.KILOMETERS, DistanceUnit.METERS, 1000],
    [2500, DistanceUnit.METERS, DistanceUnit.KILOMETERS, 2.5],
    [1, DistanceUnit.MILES, DistanceUnit.METERS, 1609.344],
    [1609.344, DistanceUnit.METERS, DistanceUnit.MILES, 1],
    [1, DistanceUnit.MILES, DistanceUnit.KILOMETERS, 1.609344],
    [7, DistanceUnit.MILES, DistanceUnit.MILES, 7],
  ])('%d %s is %d %s', (value, from, to, expected) => {
    expect(DistanceCalculator.convertDistance(value, from, to)).toBeCloseTo(expected, 9);
  });
});

describe('DistanceCalculator.formatDistance', () => {
  it.each([
    [999.4, DistanceUnit.METERS, '999 m'],
    [1000, DistanceUnit.METERS, '1 km'],
    [1549, DistanceUnit.METERS, '1.5 km'],
    [0.25, DistanceUnit.KILOMETERS, '250 m'],
    [1, DistanceUnit.KILOMETERS, '1 km'],
    [2.345, DistanceUnit.KILOMETERS, '2.35 km'],
    [3.004, DistanceUnit.MILES, '3 mi'],
  ])('%d %s reads "%s"', (value, unit, expected) => {
    expect(DistanceCalculator.formatDistance(value, unit)).toBe(expected);
  });

  it('names an unknown unit rather than guessing one', () => {
    expect(DistanceCalculator.formatDistance(4, 'leagues' as DistanceUnit)).toBe('4 leagues');
  });
});

describe('DistanceCalculator.calculateBearing', () => {
  it.each([
    ['north', at(1, 0), 0],
    ['east', at(0, 1), 90],
    ['south', at(-1, 0), 180],
    ['west', at(0, -1), 270],
  ])('is %s for a point due %s', (_label, point, expected) => {
    expect(DistanceCalculator.calculateBearing(ORIGIN, point)).toBeCloseTo(expected, 9);
  });
});

describe('DistanceCalculator.calculateDestination', () => {
  it.each([0, 45, 90, 180, 270])('lands the stated distance away on bearing %d', bearing => {
    const destination = DistanceCalculator.calculateDestination(TUNIS, 10, bearing);

    expect(DistanceCalculator.calculateDistance(TUNIS, destination).value).toBeCloseTo(10, 6);
  });

  it('heads the stated way', () => {
    const destination = DistanceCalculator.calculateDestination(TUNIS, 10, 90);

    expect(DistanceCalculator.calculateBearing(TUNIS, destination)).toBeCloseTo(90, 1);
  });

  it('takes the distance in the unit it is given', () => {
    const destination = DistanceCalculator.calculateDestination(TUNIS, 500, 0, DistanceUnit.METERS);

    expect(
      DistanceCalculator.calculateDistance(TUNIS, destination, DistanceUnit.METERS).value,
    ).toBeCloseTo(500, 4);
  });
});

describe('DistanceCalculator.isPointInRadius', () => {
  const oneKmNorth = DistanceCalculator.calculateDestination(TUNIS, 1, 0);

  it('counts a point on the edge as inside', () => {
    const exact = DistanceCalculator.calculateDistance(
      TUNIS,
      oneKmNorth,
      DistanceUnit.METERS,
    ).value;

    expect(DistanceCalculator.isPointInRadius(TUNIS, oneKmNorth, exact)).toBe(true);
  });

  it('counts a point just past the edge as outside', () => {
    expect(DistanceCalculator.isPointInRadius(TUNIS, oneKmNorth, 999)).toBe(false);
  });

  it('reads the radius in the unit given', () => {
    expect(DistanceCalculator.isPointInRadius(TUNIS, oneKmNorth, 2, DistanceUnit.KILOMETERS)).toBe(
      true,
    );
  });
});

describe('DistanceCalculator.getBoundingBox', () => {
  it('spans the radius each way, wider in longitude away from the equator', () => {
    const { northeast, southwest } = DistanceCalculator.getBoundingBox(TUNIS, 11.132);

    expect(northeast.latitude - TUNIS.latitude).toBeCloseTo(0.1, 9);
    expect(TUNIS.latitude - southwest.latitude).toBeCloseTo(0.1, 9);
    const lngHalf = northeast.longitude - TUNIS.longitude;
    expect(lngHalf).toBeCloseTo(0.1 / Math.cos((TUNIS.latitude * Math.PI) / 180), 9);
    expect(TUNIS.longitude - southwest.longitude).toBeCloseTo(lngHalf, 9);
  });

  it('reads the radius in the unit given', () => {
    const km = DistanceCalculator.getBoundingBox(TUNIS, 2);
    const meters = DistanceCalculator.getBoundingBox(TUNIS, 2000, DistanceUnit.METERS);

    expect(meters.northeast.latitude).toBeCloseTo(km.northeast.latitude, 9);
  });
});

describe('DistanceCalculator.sortByDistance and filterByRadius', () => {
  const places = [
    { id: 'far', coordinates: at(0, 3) },
    { id: 'near', coordinates: at(0, 1) },
    { id: 'middle', coordinates: at(0, 2) },
  ];

  it('sorts nearest first and attaches each distance', () => {
    const sorted = DistanceCalculator.sortByDistance(places, ORIGIN);

    expect(sorted.map(p => p.id)).toEqual(['near', 'middle', 'far']);
    expect(sorted[0]?.distance.value).toBeCloseTo(KM_PER_DEGREE, 6);
  });

  it('keeps only the places within the radius, nearest first', () => {
    const within = DistanceCalculator.filterByRadius(places, ORIGIN, KM_PER_DEGREE * 2 + 0.001);

    expect(within.map(p => p.id)).toEqual(['near', 'middle']);
  });

  it('leaves the input list as it was', () => {
    DistanceCalculator.sortByDistance(places, ORIGIN);

    expect(places.map(p => p.id)).toEqual(['far', 'near', 'middle']);
  });

  it('answers an empty list for no places', () => {
    expect(DistanceCalculator.sortByDistance([], ORIGIN)).toEqual([]);
    expect(DistanceCalculator.filterByRadius([], ORIGIN, 10)).toEqual([]);
  });
});

describe('DistanceCalculator.isValidCoordinate', () => {
  it.each([
    [at(90, 180), true],
    [at(-90, -180), true],
    [TUNIS, true],
    [at(90.0001, 0), false],
    [at(-90.0001, 0), false],
    [at(0, 180.0001), false],
    [at(0, -180.0001), false],
    [at(Number.NaN, 0), false],
    [at(0, Number.NaN), false],
  ])('%o is %s', (coord, expected) => {
    expect(DistanceCalculator.isValidCoordinate(coord)).toBe(expected);
  });
});

describe('DistanceCalculator GeoJSON conversion', () => {
  it('reads a GeoJSON point as [longitude, latitude]', () => {
    expect(DistanceCalculator.pointToCoordinate({ coordinates: [10.1815, 36.8065] })).toEqual(
      TUNIS,
    );
  });

  it('writes a GeoJSON point as [longitude, latitude]', () => {
    expect(DistanceCalculator.coordinateToPoint(TUNIS)).toEqual({
      type: 'Point',
      coordinates: [10.1815, 36.8065],
    });
  });
});

describe('DistanceCalculator.calculateCenter', () => {
  it('is the mean of the points', () => {
    expect(DistanceCalculator.calculateCenter([at(0, 0), at(2, 4), at(4, 8)])).toEqual(at(2, 4));
  });

  it('is the point itself for one point', () => {
    expect(DistanceCalculator.calculateCenter([TUNIS])).toEqual(TUNIS);
  });

  it('refuses an empty list instead of answering NaN', () => {
    expect(() => DistanceCalculator.calculateCenter([])).toThrow(
      'Cannot calculate center of empty coordinates array',
    );
  });
});

describe('DistanceCalculator.generateRandomCoordinatesInRadius', () => {
  it('gives one point by default', () => {
    expect(DistanceCalculator.generateRandomCoordinatesInRadius(TUNIS, 5)).toHaveLength(1);
  });

  it('keeps every point within the radius', () => {
    const points = DistanceCalculator.generateRandomCoordinatesInRadius(TUNIS, 5, 50);

    expect(points).toHaveLength(50);
    for (const point of points) {
      expect(DistanceCalculator.calculateDistance(TUNIS, point).value).toBeLessThanOrEqual(
        5 + 1e-9,
      );
    }
  });
});
