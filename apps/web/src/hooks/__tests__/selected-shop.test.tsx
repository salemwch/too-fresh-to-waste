import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen } from '@testing-library/react';

import { useBagShop } from '@/hooks/use-daily-bags';
import { selectedShop, useMyEstablishment } from '@/hooks/use-merchant-dashboard';
import { useAuthStore } from '@/lib/auth';
import { myEstablishment } from '@/test-support/my-establishment-fixtures';

/**
 * The shop a merchant with two shops picked in the location switcher
 * (`activeEstablishmentId`) is the shop every dashboard reader shows. The
 * single-shop hook used to cache the first shop of the list whatever was
 * picked, so the trial banner, the impact cards, the create form and the Pro
 * gate spoke about one shop while the bag cards spoke about the other.
 */

jest.mock('@/services/dashboard.service', () => ({
  dashboardService: { getMyEstablishment: jest.fn() },
}));
const getMine = (
  jest.requireMock('@/services/dashboard.service') as {
    dashboardService: { getMyEstablishment: jest.Mock };
  }
).dashboardService.getMyEstablishment;

const LAC = myEstablishment({ _id: '507f1f77bcf86cd799439011', name: 'Boulangerie du Lac' });
const MARSA = myEstablishment({ _id: '507f1f77bcf86cd799439022', name: 'Patisserie La Marsa' });

/** Two readers side by side: the single-shop hook and the daily bag cards' hook. */
function Readers() {
  const shop = useMyEstablishment();
  const bagShop = useBagShop();
  return (
    <>
      <p data-testid='shop'>{shop.data?.name ?? 'none'}</p>
      <p data-testid='bag-shop'>{bagShop.shop?.name ?? 'none'}</p>
    </>
  );
}

function renderReaders() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <Readers />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  getMine.mockReset();
  getMine.mockResolvedValue({ data: { status: 200, data: [LAC, MARSA] } });
  useAuthStore.setState({ activeEstablishmentId: null });
});
afterAll(() => {
  useAuthStore.setState({ activeEstablishmentId: null });
});

describe('the shop every dashboard reader shows', () => {
  it('is the shop the owner picked, not the first of the list', async () => {
    useAuthStore.setState({ activeEstablishmentId: MARSA._id });
    renderReaders();

    expect(await screen.findByText(MARSA.name, { selector: '[data-testid=shop]' })).toBeVisible();
    expect(screen.getByTestId('bag-shop')).toHaveTextContent(MARSA.name);
  });

  it('follows a new pick at once, from the same single read', async () => {
    useAuthStore.setState({ activeEstablishmentId: MARSA._id });
    renderReaders();
    await screen.findByText(MARSA.name, { selector: '[data-testid=shop]' });

    act(() => useAuthStore.setState({ activeEstablishmentId: LAC._id }));

    expect(screen.getByTestId('shop')).toHaveTextContent(LAC.name);
    expect(screen.getByTestId('bag-shop')).toHaveTextContent(LAC.name);
    expect(getMine).toHaveBeenCalledTimes(1);
  });

  it('is the first shop when nothing is picked ("All locations")', async () => {
    renderReaders();

    expect(await screen.findByText(LAC.name, { selector: '[data-testid=shop]' })).toBeVisible();
    expect(screen.getByTestId('bag-shop')).toHaveTextContent(LAC.name);
  });
});

describe('selectedShop', () => {
  it.each([
    ['the picked shop', [LAC, MARSA], MARSA._id, MARSA],
    ['the first shop when none is picked', [LAC, MARSA], null, LAC],
    ['the first shop when the pick is no longer owned', [LAC, MARSA], 'gone', LAC],
    ['no shop when the merchant has none', [], MARSA._id, null],
  ] as const)('gives %s', (_case, list, picked, expected) => {
    expect(selectedShop(list, picked)).toBe(expected);
  });
});
