import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';
import { OneOffOfferPanel } from '../one-off-offer-panel';
import type { CreateOneOffOfferPayload } from '@/types/dashboard';

/**
 * The create panel's optional weight per bag. The offer has carried
 * `estimatedWeight` (a string the server parses as "<number> <unit>") since
 * the schema was written, but no screen let a merchant set it, so a bag was
 * weighed from a figure in its description or title, else a category
 * estimate.
 */

const mockCreate = jest.fn();

jest.mock('@/hooks/use-merchant-dashboard', () => ({
  useMyEstablishment: () => ({
    // An approved shop on a running plan: "Publish now" is open.
    data: { _id: 'est-1', name: 'Boulangerie A', status: 'active', subscriptionStatus: 'paid' },
    isLoading: false,
  }),
  useCreateOneOffOffer: () => ({ mutateAsync: mockCreate, isPending: false }),
}));

jest.mock('../price-guidance', () => ({ PriceGuidance: () => null }));

const bag = en.dashboard.surpriseBag;

beforeEach(() => {
  mockCreate.mockReset();
  mockCreate.mockResolvedValue({});
  // Morning in Tunis, so the default lunch preset is still ahead.
  jest.useFakeTimers({ now: new Date('2026-03-10T08:00:00.000Z'), advanceTimers: true });
});

afterEach(() => {
  jest.useRealTimers();
});

function renderPanel() {
  render(
    <NextIntlClientProvider locale='en' messages={en} timeZone='Africa/Tunis'>
      <OneOffOfferPanel open onClose={() => undefined} />
    </NextIntlClientProvider>,
  );
}

/** The label reads "Weight per bag (kg)" followed by "optional". */
function weightBox(): HTMLElement {
  return screen.getByRole('textbox', { name: /^Weight per bag \(kg\)/ });
}

function typeWeight(value: string) {
  fireEvent.change(weightBox(), { target: { value } });
}

async function publishedPayload(): Promise<CreateOneOffOfferPayload> {
  fireEvent.click(screen.getByRole('button', { name: bag.publishNow }));
  await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(1));
  return (mockCreate.mock.calls[0]?.[0] as { payload: CreateOneOffOfferPayload }).payload;
}

function publishRefused() {
  fireEvent.click(screen.getByRole('button', { name: bag.publishNow }));
  expect(
    screen.getByText(
      bag.errors.weightInvalid.replace('{min, number}', '0.1').replace('{max, number}', '50'),
    ),
  ).toBeInTheDocument();
  expect(mockCreate).not.toHaveBeenCalled();
}

describe('the weight per bag', () => {
  it('is left out of the offer when the box stays empty', async () => {
    renderPanel();

    const payload = await publishedPayload();

    expect(payload).not.toHaveProperty('estimatedWeight');
  });

  it('is left out when the box holds only spaces', async () => {
    renderPanel();
    typeWeight('   ');

    const payload = await publishedPayload();

    expect(payload).not.toHaveProperty('estimatedWeight');
  });

  it.each([
    ['1.5', '1.5 kg'],
    ['1,5', '1.5 kg'],
    ['2', '2 kg'],
    [' 0.75 ', '0.75 kg'],
    ['0.1', '0.1 kg'],
    ['50', '50 kg'],
    ['1,250', '1.25 kg'],
    // An Arabic keyboard: Arabic-Indic digits and the Arabic decimal mark.
    ['١٫٥', '1.5 kg'],
    ['۲', '2 kg'],
    ['1٫5', '1.5 kg'],
  ])('sends %j as %j, the "<number> kg" the server reads', async (typed, sent) => {
    renderPanel();
    typeWeight(typed);

    const payload = await publishedPayload();

    expect(payload.estimatedWeight).toBe(sent);
  });

  it.each([
    ['below the minimum', '0.09'],
    ['zero', '0'],
    ['above the maximum', '50.001'],
    ['a unit typed in', '1.5kg'],
    ['words', 'heavy'],
    ['a negative', '-1'],
    ['two decimal marks', '1.2.3'],
    ['four decimal places', '1.2345'],
  ])('refuses %s (%j) with a sentence, and sends nothing', (_case, typed) => {
    renderPanel();
    typeWeight(typed);

    publishRefused();
  });

  it('writes the limits the way the locale writes numbers (fr: 0,1)', () => {
    render(
      <NextIntlClientProvider locale='fr' messages={fr} timeZone='Africa/Tunis'>
        <OneOffOfferPanel open onClose={() => undefined} />
      </NextIntlClientProvider>,
    );
    fireEvent.change(screen.getByRole('textbox', { name: /^Poids par panier \(kg\)/ }), {
      target: { value: '80' },
    });

    fireEvent.click(screen.getByRole('button', { name: fr.dashboard.surpriseBag.publishNow }));

    expect(screen.getByText(/entre 0,1 et 50 \(par exemple 1,5\)/)).toBeInTheDocument();
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it('is cleared when the panel is opened again', () => {
    const { rerender } = render(
      <NextIntlClientProvider locale='en' messages={en} timeZone='Africa/Tunis'>
        <OneOffOfferPanel open onClose={() => undefined} />
      </NextIntlClientProvider>,
    );
    typeWeight('3');

    for (const open of [false, true]) {
      rerender(
        <NextIntlClientProvider locale='en' messages={en} timeZone='Africa/Tunis'>
          <OneOffOfferPanel open={open} onClose={() => undefined} />
        </NextIntlClientProvider>,
      );
    }

    expect(weightBox()).toHaveValue('');
  });
});
