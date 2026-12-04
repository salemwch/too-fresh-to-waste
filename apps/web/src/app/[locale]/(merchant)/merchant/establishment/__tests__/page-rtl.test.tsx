import { fireEvent, render, screen } from '@testing-library/react';
import { createTranslator, NextIntlClientProvider } from 'next-intl';

import ar from '@/messages/ar.json';
import { establishmentService } from '@/services/establishment.service';
import { apiResponse } from '@/test-support/api-response';
import { myEstablishment } from '@/test-support/my-establishment-fixtures';

import MerchantEstablishmentPage from '../page';

/**
 * The establishment page in Arabic (right to left). The field icons were
 * pinned with a physical `left-2.5` while their fields pad the logical start
 * (`ps-4xl`), so in Arabic each icon sat on the far side, over the text. The
 * opening-hours switches slid their knob with `translate-x`, which moves right
 * in Arabic too: an open day's knob left the track. Both now follow the
 * writing direction (DESIGN.md §10.1).
 */

jest.mock('@/services/establishment.service', () => ({
  establishmentService: { getMyEstablishment: jest.fn() },
}));

const getMine = jest.mocked(establishmentService.getMyEstablishment);
const t = createTranslator({
  locale: 'ar',
  messages: ar,
  namespace: 'dashboard.merchantEstablishment',
});

const SHOP = myEstablishment({
  name: 'مخبزة البحيرة',
  phoneNumber: '+21620123456',
  email: 'lac@example.tn',
  website: 'https://lac.example.tn',
  address: { street: 'نهج بحيرة بيوا', city: 'تونس', postalCode: '1053' },
  businessHours: {
    monday: { open: '08:00', close: '19:00', closed: false },
    tuesday: { open: '08:00', close: '19:00', closed: true },
  },
  legalDocuments: {},
});

const PHYSICAL =
  /(^|\s)-?(left|right|ml|mr|pl|pr|border-l|border-r|rounded-l|rounded-r)-|text-(left|right)\b|translate-x/u;

const renderPage = () =>
  render(
    <NextIntlClientProvider locale='ar' messages={ar} timeZone='Africa/Tunis'>
      <MerchantEstablishmentPage />
    </NextIntlClientProvider>,
  );

const classesUnder = (root: Element) =>
  [root, ...root.querySelectorAll('*')]
    .map(node => node.getAttribute('class') ?? '')
    .filter(name => PHYSICAL.test(name));

beforeEach(() => {
  jest.clearAllMocks();
  getMine.mockResolvedValue(apiResponse([SHOP]));
});

describe('the establishment page in Arabic', () => {
  it('places every profile icon and field by logical sides only', async () => {
    const { container } = renderPage();
    await screen.findByDisplayValue(SHOP.name);

    expect(classesUnder(container)).toEqual([]);
    // The field icons sit at the start, where their field leaves room.
    const icons = container.querySelectorAll('svg.absolute');
    expect(icons.length).toBeGreaterThanOrEqual(6);
    for (const icon of icons) expect(icon.getAttribute('class')).toMatch(/\bstart-2\.5\b/u);
  });

  it.each([
    ['monday', true, 'justify-end'],
    ['tuesday', false, 'justify-start'],
  ] as const)(
    'the %s switch (open: %s) places its knob by flex alignment (%s), never by translate-x',
    async (day, open, alignment) => {
      const { container } = renderPage();
      await screen.findByDisplayValue(SHOP.name);
      fireEvent.click(screen.getByRole('button', { name: t('tabHours') }));

      const toggle = screen.getByRole('switch', { name: t(day) });
      expect(toggle).toHaveAttribute('aria-checked', String(open));
      expect(toggle).toHaveClass(alignment);
      expect(classesUnder(container)).toEqual([]);
    },
  );

  it("the day's switch is the shared Switch at its DESIGN.md size, and turns the day over", async () => {
    renderPage();
    await screen.findByDisplayValue(SHOP.name);
    fireEvent.click(screen.getByRole('button', { name: t('tabHours') }));

    const monday = screen.getByRole('switch', { name: t('monday') });
    // 36 x 20 track, 16px knob (DESIGN.md §13.17), no inline pixel size.
    expect(monday).toHaveClass('h-5', 'w-9');
    expect(monday).not.toHaveAttribute('style');
    expect(monday.firstElementChild).toHaveClass('size-4');

    fireEvent.click(monday);
    expect(monday).toHaveAttribute('aria-checked', 'false');
    expect(monday).toHaveClass('justify-start');
  });
});
