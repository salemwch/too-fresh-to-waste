/**
 * The hero bag's gradient is painted with the primary ramp, not raw hex
 * (CLAUDE.md hard rule 4). It uses the fixed ramp steps rather than
 * `--primary`, because this page looks the same in both themes
 * (parcless-bag.css): `--primary` would lighten the bag in dark mode.
 */
import { render } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';

import en from '@/messages/en.json';

import ParclessBagClient from '../_components/ParclessBagClient';

it('draws the bag from primary-500 to primary-600, through each stop’s own colour', () => {
  const { container } = render(
    <NextIntlClientProvider locale='en' messages={en}>
      <ParclessBagClient />
    </NextIntlClientProvider>,
  );

  const stops = Array.from(container.querySelectorAll('#bagGrad stop'));
  expect(stops.map(stop => [stop.getAttribute('stop-color'), stop.getAttribute('class')])).toEqual([
    ['currentColor', 'text-primary-500'],
    ['currentColor', 'text-primary-600'],
  ]);
});
