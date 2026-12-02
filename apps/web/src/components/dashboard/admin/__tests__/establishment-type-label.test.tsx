import { render, screen } from '@testing-library/react';
import { NextIntlClientProvider, type IntlError } from 'next-intl';
import { EstablishmentType } from '@foodwaste/shared';

import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';

import { ESTABLISHMENT_TYPES, useEstablishmentTypeLabel } from '../establishment-type-label';

/**
 * Every establishment type reads as words in each language. The admin pages
 * showed the code with its underscores swapped for spaces ("pastry shop",
 * "fruit vegetables") in every language, and the type filter offered 8 of the
 * 18 types. `ESTABLISHMENT_TYPES` is a complete `Record` over the shared enum
 * (`type-check` fails on a new type), and this suite fails until en, fr and ar
 * label it.
 */

const MESSAGES = { en, fr, ar } as const;
type Locale = keyof typeof MESSAGES;
const LOCALES = Object.keys(MESSAGES) as Locale[];

let intlErrors: IntlError[] = [];

beforeEach(() => {
  intlErrors = [];
});

afterEach(() => {
  // A missing message renders its key path and reports here; none may.
  expect(intlErrors.map(e => e.message)).toEqual([]);
});

function Labels({ types }: { types: readonly string[] }) {
  const label = useEstablishmentTypeLabel();
  return (
    <ul>
      {types.map(type => (
        <li key={type} data-testid={type}>
          {label(type)}
        </li>
      ))}
    </ul>
  );
}

function renderLabels(locale: Locale, types: readonly string[]) {
  return render(
    <NextIntlClientProvider
      locale={locale}
      messages={MESSAGES[locale]}
      onError={error => intlErrors.push(error)}
    >
      <Labels types={types} />
    </NextIntlClientProvider>,
  );
}

it('lists every type of the shared enum, once', () => {
  expect([...ESTABLISHMENT_TYPES].sort()).toEqual(Object.values(EstablishmentType).sort());
});

describe.each(LOCALES)('in %s', locale => {
  const labels = MESSAGES[locale].dashboard.adminShared.establishmentTypes as Record<
    string,
    unknown
  >;

  it('labels exactly the types the enum lists, none extra', () => {
    expect(Object.keys(labels).sort()).toEqual([...ESTABLISHMENT_TYPES].sort());
    for (const type of ESTABLISHMENT_TYPES) {
      expect(typeof labels[type]).toBe('string');
      expect(String(labels[type]).trim()).not.toBe('');
      expect(labels[type]).not.toContain('_');
    }
  });

  it('shows each type as its label, never as its code', () => {
    renderLabels(locale, ESTABLISHMENT_TYPES);

    for (const type of ESTABLISHMENT_TYPES) {
      expect(screen.getByTestId(type)).toHaveTextContent(String(labels[type]));
    }
  });
});

it('a type the enum does not list (an older document) reads as its words', () => {
  renderLabels('fr', ['food_truck']);

  expect(screen.getByTestId('food_truck')).toHaveTextContent('food truck');
});

it('a property every object has is not a type', () => {
  renderLabels('en', ['toString']);

  expect(screen.getByTestId('toString')).toHaveTextContent('toString');
});
