import { cleanup, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';

import en from '@/messages/en.json';
import { STATUS_COLORS } from '@/lib/status-colors';
import type { LiveDriver } from '@/types/admin';

import { DriverFleetMap } from '../driver-fleet-map';

/**
 * An en-route driver is drawn in the brand primary, read from the `--primary`
 * token (as `driver-report-map.tsx` reads its markers), not from a hex copy of
 * it: the marker, the route line and the legend swatch are the same colour.
 * The map library is mocked to plain elements that expose the colours given.
 */
jest.mock('@/lib/google-maps', () => ({
  ...jest.requireActual('@/lib/google-maps'),
  GOOGLE_MAPS_API_KEY: 'test-key',
}));
jest.mock('@/hooks/use-maps-auth-failure', () => ({ useMapsAuthFailure: () => false }));
jest.mock('@react-google-maps/api', () => ({
  useJsApiLoader: () => ({ isLoaded: true, loadError: undefined }),
  GoogleMap: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  MarkerF: ({ title, icon }: { title: string; icon?: { fillColor?: string | null } }) => (
    <div data-testid='marker' data-title={title} data-fill={icon?.fillColor ?? ''} />
  ),
  PolylineF: ({ options }: { options: { strokeColor?: string | null } }) => (
    <div data-testid='route' data-stroke={options.strokeColor ?? ''} />
  ),
  InfoWindowF: () => null,
}));

const DRIVER: LiveDriver = {
  _id: 'd1',
  firstName: 'Sami',
  lastName: 'Ben Salah',
  phoneNumber: null,
  activity: 'en_route',
  position: { lat: 36.8, lng: 10.18, at: '2026-12-05T09:00:00.000Z' },
  assignment: null,
};

const root = document.documentElement;
beforeAll(() => {
  (globalThis as unknown as { google: unknown }).google = {
    maps: { SymbolPath: { CIRCLE: 0 }, Size: class {} },
  };
});
afterEach(() => {
  root.style.removeProperty('--primary');
  root.style.removeProperty('--input');
});

function renderMap(drivers: LiveDriver[]) {
  return render(
    <NextIntlClientProvider locale='en' messages={en}>
      <DriverFleetMap drivers={drivers} isLoading={false} selectedId={null} onSelect={jest.fn()} />
    </NextIntlClientProvider>,
  );
}

describe('the fleet map colours', () => {
  it('draws an en-route driver and its legend swatch in the primary token', () => {
    root.style.setProperty('--primary', '186 41% 20%');
    const { container } = renderMap([DRIVER]);

    expect(screen.getByTestId('marker')).toHaveAttribute('data-fill', 'hsl(186, 41%, 20%)');
    const swatch = screen.getByText(en.adminDrivers.map.activity.en_route).querySelector('span');
    expect(swatch).toHaveStyle({ backgroundColor: 'hsl(186, 41%, 20%)' });
    expect(container.innerHTML).not.toMatch(/1e4448|30,\s*68,\s*72/iu);
  });

  it("draws the selected driver's route in the same token", () => {
    root.style.setProperty('--primary', '186 41% 20%');
    const assigned = {
      ...DRIVER,
      assignment: {
        orderId: 'o1',
        orderNumber: 'ORD-1',
        status: 'out_for_delivery',
        pickup: { name: 'Shop', lat: 36.81, lng: 10.17 },
        destination: { city: 'Tunis', lat: 36.79, lng: 10.19 },
      },
    } satisfies LiveDriver;
    render(
      <NextIntlClientProvider locale='en' messages={en}>
        <DriverFleetMap
          drivers={[assigned]}
          isLoading={false}
          selectedId='d1'
          onSelect={jest.fn()}
        />
      </NextIntlClientProvider>,
    );

    expect(screen.getByTestId('route')).toHaveAttribute('data-stroke', 'hsl(186, 41%, 20%)');
  });

  it('follows the token in the dark theme', () => {
    root.style.setProperty('--primary', '186 40% 52%');
    renderMap([DRIVER]);

    expect(screen.getByTestId('marker')).toHaveAttribute('data-fill', 'hsl(186, 40%, 52%)');
  });

  it('keeps the other activities in their own colours', () => {
    root.style.setProperty('--primary', '186 41% 20%');
    renderMap([{ ...DRIVER, activity: 'idle' }]);

    expect(screen.getByTestId('marker').getAttribute('data-fill')).not.toBe('hsl(186, 41%, 20%)');
    expect(screen.getByTestId('marker').getAttribute('data-fill')).not.toBe('');
  });

  it.each([
    ['idle', STATUS_COLORS.success],
    ['stale', STATUS_COLORS.warning],
  ] as const)('draws a driver %s in its status colour', (activity, colour) => {
    renderMap([{ ...DRIVER, activity }]);

    expect(screen.getByTestId('marker')).toHaveAttribute('data-fill', colour);
  });

  it('draws an offline driver in the --input token, and nothing before the page has it', () => {
    root.style.setProperty('--input', '174 8% 50%');
    renderMap([{ ...DRIVER, activity: 'offline' }]);
    expect(screen.getByTestId('marker')).toHaveAttribute('data-fill', 'hsl(174, 8%, 50%)');

    cleanup();
    root.style.removeProperty('--input');
    renderMap([{ ...DRIVER, activity: 'offline' }]);
    expect(screen.getByTestId('marker')).toHaveAttribute('data-fill', '');
  });
});
