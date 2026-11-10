import { isInsideTunisia, TUNISIA_BOUNDING_BOX } from '../establishment-location.constants';

describe('isInsideTunisia', () => {
  const box = TUNISIA_BOUNDING_BOX;

  it.each([
    ['Tunis', 36.8065, 10.1815],
    ['Djerba (Houmt Souk)', 33.8758, 10.8575],
    ['Tabarka', 36.9544, 8.7581],
    ['Borj El Khadra (south tip)', 30.25, 9.55],
    ['La Galite (north islands)', 37.53, 8.94],
  ])('a point in Tunisia is inside: %s', (_label, lat, lng) => {
    expect(isInsideTunisia(lat, lng)).toBe(true);
  });

  it.each([
    ['Algiers', 36.7538, 3.0588],
    ['Tripoli', 32.8872, 13.1913],
    ['Palermo', 38.1157, 13.3615],
    ['Null Island', 0, 0],
  ])('a point outside the box is outside: %s', (_label, lat, lng) => {
    expect(isInsideTunisia(lat, lng)).toBe(false);
  });

  it('includes every edge and refuses one step past each', () => {
    const midLat = (box.minLatitude + box.maxLatitude) / 2;
    const midLng = (box.minLongitude + box.maxLongitude) / 2;
    expect(isInsideTunisia(box.minLatitude, midLng)).toBe(true);
    expect(isInsideTunisia(box.maxLatitude, midLng)).toBe(true);
    expect(isInsideTunisia(midLat, box.minLongitude)).toBe(true);
    expect(isInsideTunisia(midLat, box.maxLongitude)).toBe(true);
    expect(isInsideTunisia(box.minLatitude - 0.001, midLng)).toBe(false);
    expect(isInsideTunisia(box.maxLatitude + 0.001, midLng)).toBe(false);
    expect(isInsideTunisia(midLat, box.minLongitude - 0.001)).toBe(false);
    expect(isInsideTunisia(midLat, box.maxLongitude + 0.001)).toBe(false);
  });

  it.each([
    ['NaN latitude', Number.NaN, 10],
    ['NaN longitude', 36, Number.NaN],
    ['infinite latitude', Number.POSITIVE_INFINITY, 10],
  ])('an unusable number is outside: %s', (_label, lat, lng) => {
    expect(isInsideTunisia(lat, lng)).toBe(false);
  });
});
