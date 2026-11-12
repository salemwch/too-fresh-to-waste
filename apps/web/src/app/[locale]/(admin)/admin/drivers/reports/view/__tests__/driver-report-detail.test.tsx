import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import type { ReactNode } from 'react';

import en from '@/messages/en.json';
import { formatDateTime, formatMoney } from '@/lib/format';
import { adminService } from '@/services/admin.service';

import { DriverReportDetailView } from '../driver-report-detail';

import type { DriverReport, DriverReportDetail } from '@/types/admin';

/**
 * One driver report: every field the API sends reaches the screen, a failure
 * from an old app (no position) shows the rest and says so, and "Mark
 * reviewed" sends the PATCH and refetches. The real hooks run; the HTTP
 * service and the Google Maps script are replaced.
 */

jest.mock('@/services/admin.service', () => ({
  adminService: {
    getDriverReport: jest.fn(),
    getDriverReports: jest.fn(),
    reviewDriverReport: jest.fn(),
  },
}));
jest.mock('sonner', () => ({ toast: { success: jest.fn(), error: jest.fn() } }));

let mockMapsKey = 'test-key';
jest.mock('@/lib/google-maps', () => ({
  ...jest.requireActual('@/lib/google-maps'),
  get GOOGLE_MAPS_API_KEY() {
    return mockMapsKey;
  },
}));
jest.mock('@react-google-maps/api', () => ({
  useJsApiLoader: () => ({ isLoaded: true, loadError: undefined }),
  GoogleMap: ({ children }: { children: ReactNode }) => (
    <div data-testid='google-map'>{children}</div>
  ),
  MarkerF: ({ title }: { title: string }) => <div data-testid='marker' title={title} />,
  PolylineF: ({ path }: { path: unknown[] }) => (
    <div data-testid='trail' data-points={path.length} />
  ),
}));

const getReport = adminService.getDriverReport as jest.MockedFunction<
  typeof adminService.getDriverReport
>;
const review = adminService.reviewDriverReport as jest.MockedFunction<
  typeof adminService.reviewDriverReport
>;

const r = en.adminDrivers.reports;
const d = r.detail;
const statuses = en.adminOrders.statuses;

const REPORT_ID = '66a1b2c3d4e5f6789012ab01';

const REPORT: DriverReport = {
  id: REPORT_ID,
  orderId: '66a1b2c3d4e5f6789012cd01',
  driverId: '66a1b2c3d4e5f6789012ef01',
  establishmentId: '66a1b2c3d4e5f6789012aa01',
  clientReportId: 'c1f2e3d4-0000-4000-8000-000000000001',
  kind: 'REPORT',
  reason: 'CUSTOMER_UNREACHABLE',
  note: 'Rang three times, no answer',
  position: { lat: 36.84, lng: 10.23 },
  accuracyMeters: 12,
  distanceToCustomerMeters: 85,
  distanceToStoreMeters: 3450,
  orderStatusAtReport: 'out_for_delivery',
  reviewStatus: 'OPEN',
  reviewedBy: null,
  reviewedAt: null,
  adminNote: null,
  createdAt: '2026-11-11T09:30:00.000Z',
  updatedAt: '2026-11-11T09:30:00.000Z',
};

const makeDetail = (): DriverReportDetail => ({
  report: { ...REPORT },
  order: {
    id: REPORT.orderId,
    orderNumber: 'ORD-1042',
    status: 'cancelled',
    createdAt: '2026-11-11T08:00:00.000Z',
    driverAssignedAt: '2026-11-11T08:20:00.000Z',
    driverPickedUpAt: '2026-11-11T08:50:00.000Z',
    deliveredAt: null,
    cancelledAt: '2026-11-11T10:00:00.000Z',
    deliveryFailure: {
      reason: 'CUSTOMER_REFUSED',
      faultParty: 'CUSTOMER',
      recovery: 'RETURNED_TO_MERCHANT',
      notes: 'Refused at the door',
      recordedAt: '2026-11-11T10:00:00.000Z',
    },
    driverInstruction: {
      payMerchant: 6.3,
      collectFromCustomer: 13.5,
      driverKeeps: 2.4,
      frozenAt: '2026-11-11T08:50:00.000Z',
    },
  },
  driver: { id: REPORT.driverId, name: 'Sami Ben Ali', phone: '+21622111222' },
  customer: { id: '66a1b2c3d4e5f6789012bb01', firstName: 'Leila', phone: '+21655333444' },
  store: {
    id: REPORT.establishmentId,
    name: 'Boulangerie Lac',
    address: { street: '12 Rue du Lac', city: 'Tunis', postalCode: '1053', country: 'Tunisia' },
    position: { lat: 36.83, lng: 10.24 },
  },
  customerPin: { lat: 36.841, lng: 10.231 },
  trailTruncated: false,
  trailExpired: false,
  trail: [
    { lat: 36.83, lng: 10.24, at: '2026-11-11T08:50:00.000Z' },
    { lat: 36.835, lng: 10.235, at: '2026-11-11T09:10:00.000Z' },
    { lat: 36.84, lng: 10.23, at: '2026-11-11T09:30:00.000Z' },
  ],
  otherReports: [
    {
      ...REPORT,
      id: '66a1b2c3d4e5f6789012ab02',
      kind: 'FAILURE',
      clientReportId: null,
      reason: 'CUSTOMER_REFUSED',
      note: 'Gave up',
      distanceToCustomerMeters: 40,
      createdAt: '2026-11-11T10:00:00.000Z',
    },
  ],
});

function envelope<T>(data: T) {
  return { data: { status: 200, data, timestamp: '2026-11-11T10:00:00.000Z' } } as never;
}

function renderView(reportId: string = REPORT_ID) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <NextIntlClientProvider locale='en' messages={en}>
        <DriverReportDetailView reportId={reportId} />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}

const section = (name: string) => screen.getByRole('region', { name });

/** The value a `<dt>` labels: its `<dd>`. */
function factValue(scope: ReturnType<typeof within>, label: string) {
  const term = scope.getAllByText(label).find((el: HTMLElement) => el.tagName === 'DT');
  return term?.nextElementSibling?.textContent ?? null;
}

beforeAll(() => {
  (globalThis as unknown as { google: unknown }).google = {
    maps: { SymbolPath: { CIRCLE: 0 } },
  };
});

beforeEach(() => {
  jest.clearAllMocks();
  mockMapsKey = 'test-key';
});

describe('DriverReportDetailView', () => {
  it('asks for the report of the route id', async () => {
    getReport.mockResolvedValue(envelope(makeDetail()));
    renderView();

    await screen.findByText(d.title.replace('{number}', 'ORD-1042'));
    expect(getReport).toHaveBeenCalledWith(REPORT_ID);
  });

  it('shows the report: kind, reason, note, status at the report, both distances, accuracy, time', async () => {
    getReport.mockResolvedValue(envelope(makeDetail()));
    renderView();

    const facts = within(await screen.findByRole('region', { name: d.report.heading }));
    expect(facts.getByText(r.kind.REPORT)).toBeTruthy();
    expect(facts.getByText(r.reason.CUSTOMER_UNREACHABLE)).toBeTruthy();
    expect(facts.getByText('Rang three times, no answer')).toBeTruthy();
    expect(facts.getByText(statuses.out_for_delivery)).toBeTruthy();
    expect(facts.getByText('85 m')).toBeTruthy();
    expect(facts.getByText('3.5 km')).toBeTruthy();
    expect(facts.getByText('± 12 m')).toBeTruthy();
    expect(facts.getByText(formatDateTime('en', REPORT.createdAt)!)).toBeTruthy();
  });

  it('shows the order: status, timestamps, the failure with its notes, and the money at pickup', async () => {
    getReport.mockResolvedValue(envelope(makeDetail()));
    renderView();

    const order = within(await screen.findByRole('region', { name: d.order.heading }));
    expect(order.getByText('ORD-1042')).toBeTruthy();
    expect(factValue(order, d.order.status)).toBe(statuses.cancelled);
    expect(factValue(order, d.order.cancelled)).toBe(
      formatDateTime('en', '2026-11-11T10:00:00.000Z'),
    );
    expect(order.getByText(d.order.pickedUp)).toBeTruthy();
    expect(order.queryByText(d.order.delivered)).toBeNull();
    expect(order.getByText(r.reason.CUSTOMER_REFUSED)).toBeTruthy();
    expect(order.getByText(d.order.fault.CUSTOMER)).toBeTruthy();
    expect(order.getByText(d.order.recoveryValue.RETURNED_TO_MERCHANT)).toBeTruthy();
    expect(order.getByText('Refused at the door')).toBeTruthy();
    expect(factValue(order, d.order.payMerchant)).toBe(formatMoney('en', 6.3));
    expect(factValue(order, d.order.collectFromCustomer)).toBe(formatMoney('en', 13.5));
    expect(factValue(order, d.order.driverKeeps)).toBe(formatMoney('en', 2.4));
  });

  it('before pickup, says the amounts are not fixed yet', async () => {
    const detail = makeDetail();
    detail.order.driverInstruction = null;
    detail.order.deliveryFailure = null;
    getReport.mockResolvedValue(envelope(detail));
    renderView();

    const order = within(await screen.findByRole('region', { name: d.order.heading }));
    expect(order.getByText(d.order.noMoney)).toBeTruthy();
    expect(order.queryByText(d.order.failure)).toBeNull();
  });

  it('gives the driver and the customer a tel: link each, and the store its address', async () => {
    getReport.mockResolvedValue(envelope(makeDetail()));
    renderView();

    await screen.findByRole('region', { name: d.people.heading });
    const call = (name: string) =>
      screen.getByRole('link', { name: d.people.call.replace('{name}', name) });
    expect(call('Sami Ben Ali').getAttribute('href')).toBe('tel:+21622111222');
    expect(call('Leila').getAttribute('href')).toBe('tel:+21655333444');

    const store = within(section(d.store.heading));
    expect(store.getByText('Boulangerie Lac')).toBeTruthy();
    expect(store.getByText('12 Rue du Lac')).toBeTruthy();
    expect(store.getByText('1053 Tunis')).toBeTruthy();
  });

  it('a person with no number gets no link', async () => {
    const detail = makeDetail();
    detail.customer = { ...detail.customer, firstName: null, phone: null };
    getReport.mockResolvedValue(envelope(detail));
    renderView();

    const people = within(await screen.findByRole('region', { name: d.people.heading }));
    expect(people.getByText(d.people.noName)).toBeTruthy();
    expect(people.getByText(d.people.noPhone)).toBeTruthy();
    expect(people.getAllByRole('link')).toHaveLength(1);
  });

  it('lists the other reports on the order as a timeline linking to each', async () => {
    getReport.mockResolvedValue(envelope(makeDetail()));
    renderView();

    const timeline = within(await screen.findByRole('region', { name: d.timeline.heading }));
    expect(timeline.getByText(r.kind.FAILURE)).toBeTruthy();
    expect(timeline.getByText('Gave up')).toBeTruthy();
    expect(
      timeline.getByRole('link', { name: r.reason.CUSTOMER_REFUSED }).getAttribute('href'),
    ).toBe('/en/admin/drivers/reports/view?id=66a1b2c3d4e5f6789012ab02');
  });

  it('draws the driver, the pin and the store, the route, and a legend for each', async () => {
    getReport.mockResolvedValue(envelope(makeDetail()));
    renderView();

    await screen.findByTestId('google-map');
    const titles = screen.getAllByTestId('marker').map(m => m.getAttribute('title'));
    expect(titles.sort()).toEqual(
      [d.map.legendCustomer, d.map.legendDriver, d.map.legendStore].sort(),
    );
    expect(screen.getByTestId('trail').getAttribute('data-points')).toBe('3');
    const legend = within(screen.getByRole('list', { name: d.map.title }));
    for (const label of [d.map.legendDriver, d.map.legendCustomer, d.map.legendStore]) {
      expect(legend.getByText(label)).toBeTruthy();
    }
    expect(legend.getByText(d.map.legendTrail)).toBeTruthy();
    expect(legend.queryByText(d.map.legendTrailPoint)).toBeNull();
    expect(screen.queryByText(d.map.noDriverPosition)).toBeNull();
  });

  it('a failure with no position shows the rest without a driver marker, and says so', async () => {
    const detail = makeDetail();
    detail.report = {
      ...detail.report,
      kind: 'FAILURE',
      reason: 'CUSTOMER_REFUSED',
      position: null,
      accuracyMeters: null,
      distanceToCustomerMeters: null,
      distanceToStoreMeters: null,
    };
    getReport.mockResolvedValue(envelope(detail));
    renderView();

    expect(await screen.findByText(d.map.noDriverPosition)).toBeTruthy();
    const titles = screen.getAllByTestId('marker').map(m => m.getAttribute('title'));
    expect(titles.sort()).toEqual([d.map.legendCustomer, d.map.legendStore].sort());
    expect(
      within(screen.getByRole('list', { name: d.map.title })).queryByText(d.map.legendDriver),
    ).toBeNull();
    const facts = within(section(d.report.heading));
    expect(facts.getAllByText(d.report.noDistance)).toHaveLength(2);
    expect(facts.getByText(d.report.noAccuracy)).toBeTruthy();
  });

  it('with nothing to place, the map says so', async () => {
    const detail = makeDetail();
    detail.report = { ...detail.report, position: null };
    detail.customerPin = null;
    detail.store = { ...detail.store, position: null };
    detail.trail = [];
    getReport.mockResolvedValue(envelope(detail));
    renderView();

    expect(await screen.findByText(d.map.noPositionsTitle)).toBeTruthy();
    expect(screen.queryByTestId('google-map')).toBeNull();
  });

  it('with no Maps key, explains it and keeps every detail', async () => {
    mockMapsKey = '';
    getReport.mockResolvedValue(envelope(makeDetail()));
    renderView();

    expect(await screen.findByText(d.map.noKeyTitle)).toBeTruthy();
    expect(screen.queryByTestId('google-map')).toBeNull();
    expect(section(d.report.heading)).toBeTruthy();
    expect(section(d.order.heading)).toBeTruthy();
  });

  it('"Mark reviewed" sends the PATCH with the note and refetches the report', async () => {
    getReport.mockResolvedValueOnce(envelope(makeDetail()));
    const reviewed = makeDetail();
    reviewed.report = {
      ...reviewed.report,
      reviewStatus: 'REVIEWED',
      reviewedAt: new Date().toISOString(),
      adminNote: 'Called the customer',
    };
    getReport.mockResolvedValueOnce(envelope(reviewed));
    review.mockResolvedValue(envelope(reviewed.report));
    renderView();

    const card = within(await screen.findByRole('region', { name: d.review.heading }));
    fireEvent.change(card.getByLabelText(d.review.note), {
      target: { value: '  Called the customer  ' },
    });
    fireEvent.click(card.getByRole('button', { name: d.review.button }));

    await waitFor(() => expect(review).toHaveBeenCalledWith(REPORT_ID, 'Called the customer'));
    expect(await screen.findByText('Called the customer')).toBeTruthy();
    expect(getReport).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('button', { name: d.review.button })).toBeNull();
  });

  it('a blank note is not sent', async () => {
    getReport.mockResolvedValue(envelope(makeDetail()));
    review.mockResolvedValue(envelope(REPORT));
    renderView();

    const card = within(await screen.findByRole('region', { name: d.review.heading }));
    fireEvent.change(card.getByLabelText(d.review.note), { target: { value: '   ' } });
    fireEvent.click(card.getByRole('button', { name: d.review.button }));

    await waitFor(() => expect(review).toHaveBeenCalledWith(REPORT_ID, undefined));
  });

  it('a failed review says so and leaves the report open', async () => {
    getReport.mockResolvedValue(envelope(makeDetail()));
    review.mockRejectedValue(new Error('Request failed with status code 500'));
    renderView();

    const card = within(await screen.findByRole('region', { name: d.review.heading }));
    fireEvent.click(card.getByRole('button', { name: d.review.button }));

    expect(await card.findByRole('alert')).toBeTruthy();
    expect(card.getByText(d.review.failed)).toBeTruthy();
    expect(screen.queryByText(/status code/)).toBeNull();
    expect(getReport).toHaveBeenCalledTimes(1);
    expect(card.getByRole('button', { name: d.review.button })).toBeTruthy();
  });

  it('a reviewed report shows when and the note, with no action', async () => {
    const detail = makeDetail();
    detail.report = {
      ...detail.report,
      reviewStatus: 'REVIEWED',
      reviewedAt: new Date().toISOString(),
      adminNote: 'Driver was right',
    };
    getReport.mockResolvedValue(envelope(detail));
    renderView();

    const card = within(await screen.findByRole('region', { name: d.review.heading }));
    expect(card.getByText('Driver was right')).toBeTruthy();
    expect(card.queryByRole('button')).toBeNull();
  });

  it('shows the page skeleton while loading', () => {
    getReport.mockReturnValue(new Promise(() => {}) as never);
    const { container } = renderView();

    expect(container.querySelector('[aria-busy="true"]')).not.toBeNull();
    expect(container.querySelectorAll('.animate-pulse').length).toBeGreaterThan(0);
  });

  it('shows a translated error with a retry', async () => {
    getReport.mockRejectedValueOnce(new Error('Request failed with status code 404'));
    renderView();

    const alert = within(await screen.findByRole('alert'));
    expect(alert.getByText(d.errorTitle)).toBeTruthy();
    expect(screen.queryByText(/status code/)).toBeNull();

    getReport.mockResolvedValue(envelope(makeDetail()));
    fireEvent.click(alert.getByRole('button', { name: r.retry }));
    expect(await screen.findByRole('region', { name: d.report.heading })).toBeTruthy();
  });

  it('a report the API does not have says so, links back to the list, and offers no retry', async () => {
    getReport.mockRejectedValue({
      message: 'Request failed with status code 404',
      response: {
        status: 404,
        data: { status: 404, code: 'DRIVER_REPORT_NOT_FOUND', message: 'Not found' },
      },
    });
    renderView();

    const state = within(await screen.findByRole('region', { name: d.notFoundTitle }));
    expect(state.getByText(d.notFoundBody)).toBeTruthy();
    expect(state.getByRole('link', { name: d.notFoundLink }).getAttribute('href')).toBe(
      '/en/admin/drivers/reports',
    );
    expect(screen.queryByRole('button', { name: r.retry })).toBeNull();
    expect(screen.queryByText(d.errorTitle)).toBeNull();
  });

  it('any other failure keeps the generic error and its retry', async () => {
    getReport.mockRejectedValue({
      response: { status: 404, data: { status: 404, code: 'ROUTE_NOT_FOUND' } },
    });
    renderView();

    const alert = within(await screen.findByRole('alert'));
    expect(alert.getByText(d.errorTitle)).toBeTruthy();
    expect(alert.getByRole('button', { name: r.retry })).toBeTruthy();
    expect(screen.queryByText(d.notFoundTitle)).toBeNull();
  });

  it('an expired, empty trail says it was deleted after its retention period', async () => {
    const detail = makeDetail();
    detail.trail = [];
    detail.trailExpired = true;
    getReport.mockResolvedValue(envelope(detail));
    renderView();

    expect(await screen.findByText(d.map.trailExpired)).toBeTruthy();
    expect(screen.queryByTestId('trail')).toBeNull();
    expect(screen.queryByText(d.map.trailTruncated)).toBeNull();
  });

  it('an expired report whose points are still there draws them and claims no deletion', async () => {
    const detail = makeDetail();
    detail.trailExpired = true;
    getReport.mockResolvedValue(envelope(detail));
    renderView();

    expect((await screen.findByTestId('trail')).getAttribute('data-points')).toBe('3');
    expect(screen.queryByText(d.map.trailExpired)).toBeNull();
  });

  it('a truncated trail says only the latest part of the route is shown', async () => {
    const detail = makeDetail();
    detail.trailTruncated = true;
    getReport.mockResolvedValue(envelope(detail));
    renderView();

    expect(await screen.findByText(d.map.trailTruncated)).toBeTruthy();
    expect(screen.getByTestId('trail').getAttribute('data-points')).toBe('3');
  });

  it('a whole trail carries neither notice', async () => {
    getReport.mockResolvedValue(envelope(makeDetail()));
    renderView();

    await screen.findByTestId('trail');
    expect(screen.queryByText(d.map.trailTruncated)).toBeNull();
    expect(screen.queryByText(d.map.trailExpired)).toBeNull();
  });

  it('a trail of one point is drawn as a marker with its own legend entry', async () => {
    const detail = makeDetail();
    detail.trail = [{ lat: 36.835, lng: 10.235, at: '2026-11-11T09:10:00.000Z' }];
    getReport.mockResolvedValue(envelope(detail));
    renderView();

    await screen.findByTestId('google-map');
    expect(screen.queryByTestId('trail')).toBeNull();
    const titles = screen.getAllByTestId('marker').map(m => m.getAttribute('title'));
    expect(titles.filter(title => title === d.map.legendTrailPoint)).toHaveLength(1);
    const legend = within(screen.getByRole('list', { name: d.map.title }));
    expect(legend.getByText(d.map.legendTrailPoint)).toBeTruthy();
    expect(legend.queryByText(d.map.legendTrail)).toBeNull();
  });

  it('a trail of one point alone is still placed on the map', async () => {
    const detail = makeDetail();
    detail.report = { ...detail.report, position: null };
    detail.customerPin = null;
    detail.store = { ...detail.store, position: null };
    detail.trail = [{ lat: 36.835, lng: 10.235, at: '2026-11-11T09:10:00.000Z' }];
    getReport.mockResolvedValue(envelope(detail));
    renderView();

    await screen.findByTestId('google-map');
    expect(screen.getAllByTestId('marker').map(m => m.getAttribute('title'))).toEqual([
      d.map.legendTrailPoint,
    ]);
    expect(screen.queryByText(d.map.noPositionsTitle)).toBeNull();
  });

  it.each([[''], ['not-an-id'], ['66a1b2c3d4e5f6789012ab0']])(
    'a link with id %p is never fetched and says the link is wrong, with no retry',
    reportId => {
      renderView(reportId);

      const alert = within(screen.getByRole('alert'));
      expect(alert.getByText(d.badLinkBody)).toBeTruthy();
      expect(alert.queryByRole('button')).toBeNull();
      expect(getReport).not.toHaveBeenCalled();
    },
  );
});
