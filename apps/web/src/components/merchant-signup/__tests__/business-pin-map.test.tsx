/**
 * The pin map of a business typed by hand: a pin set from outside the map
 * ("Use my current location") is brought into view, including one set while
 * the Maps script was still loading.
 */
import { useEffect, type ReactNode } from 'react';
import { render } from '@testing-library/react';

import { BusinessPinMap } from '../business-pin-map';

const mockLoader = { isLoaded: false, loadError: undefined as Error | undefined };
const mockMap = {
  panTo: jest.fn(),
  setZoom: jest.fn(),
  getBounds: jest.fn((): { contains: () => boolean } | undefined => undefined),
};

jest.mock('@react-google-maps/api', () => ({
  useJsApiLoader: () => mockLoader,
  GoogleMap: ({ onLoad, children }: { onLoad: (map: unknown) => void; children: ReactNode }) => {
    // The real map calls onLoad once, after it has drawn.
    useEffect(() => onLoad(mockMap), []); // eslint-disable-line react-hooks/exhaustive-deps
    return <div data-testid='google-map'>{children}</div>;
  },
  MarkerF: () => <div data-testid='marker' />,
}));
jest.mock('@/lib/google-maps', () => ({
  GOOGLE_MAPS_API_KEY: 'test-key',
  TUNIS_CENTRE: { lat: 36.8065, lng: 10.1815 },
}));

const SFAX = { lat: 34.7406, lng: 10.7603 };
const STREET_ZOOM = 17;

function mapWith(pin: { lat: number; lng: number } | null) {
  return <BusinessPinMap pin={pin} onPin={jest.fn()} onUnavailable={jest.fn()} label='Map' />;
}

beforeEach(() => {
  jest.clearAllMocks();
  mockLoader.isLoaded = false;
  mockLoader.loadError = undefined;
});

it('a pin set while the script loads: the map is brought to it as it loads', () => {
  const view = render(mapWith(null));
  view.rerender(mapWith(SFAX));
  expect(mockMap.panTo).not.toHaveBeenCalled();

  mockLoader.isLoaded = true;
  view.rerender(mapWith(SFAX));
  expect(mockMap.panTo).toHaveBeenCalledWith(SFAX);
  expect(mockMap.setZoom).toHaveBeenCalledWith(STREET_ZOOM);
});

it('a map with no pin stays on Tunis', () => {
  mockLoader.isLoaded = true;
  render(mapWith(null));
  expect(mockMap.panTo).not.toHaveBeenCalled();
});

it('a pin set after the map loaded and out of view is panned to', () => {
  mockLoader.isLoaded = true;
  const view = render(mapWith(null));
  view.rerender(mapWith(SFAX));
  expect(mockMap.panTo).toHaveBeenCalledWith(SFAX);
});
