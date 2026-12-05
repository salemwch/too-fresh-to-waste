import { render, screen } from '@testing-library/react';
import { NextIntlClientProvider, type IntlError } from 'next-intl';

import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';

import {
  ADMIN_ACTIONS,
  AUDIT_TARGET_TYPES,
  isAdminAction,
  useAdminActionLabel,
  useAuditTargetTypeLabel,
} from '../admin-action-label';

/**
 * Every admin audit action reads as words in each language. The list used to
 * be a hand copy of the backend's enum that had fallen nine actions behind
 * (trial extended, marked as paid, the offer actions...), so the feed and the
 * audit log showed `establishment_trial_extended` as is. `ADMIN_ACTIONS` is
 * now a complete `Record` over the generated API type (`type-check` fails on a
 * new action), and this suite fails until en, fr and ar label it.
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

function Labels({ actions }: { actions: readonly string[] }) {
  const label = useAdminActionLabel();
  return (
    <ul>
      {actions.map(a => (
        <li key={a} data-testid={a}>
          {label(a)}
        </li>
      ))}
    </ul>
  );
}

function renderLabels(locale: Locale, actions: readonly string[]) {
  return render(
    <NextIntlClientProvider
      locale={locale}
      messages={MESSAGES[locale]}
      onError={error => intlErrors.push(error)}
    >
      <Labels actions={actions} />
    </NextIntlClientProvider>,
  );
}

it('lists the 32 actions the API documents', () => {
  expect(ADMIN_ACTIONS).toHaveLength(32);
  expect(ADMIN_ACTIONS).toContain('establishment_publishing_stop_lifted');
});

describe.each(LOCALES)('in %s', locale => {
  const labels = MESSAGES[locale].dashboard.adminShared.auditActions as Record<string, unknown>;

  it('labels exactly the actions the API documents, none extra', () => {
    expect(Object.keys(labels).sort()).toEqual([...ADMIN_ACTIONS].sort());
    for (const action of ADMIN_ACTIONS) {
      expect(typeof labels[action]).toBe('string');
      expect(String(labels[action]).trim()).not.toBe('');
      expect(labels[action]).not.toContain('_');
    }
  });

  it('shows each action as its label, never as its code', () => {
    renderLabels(locale, ADMIN_ACTIONS);

    for (const action of ADMIN_ACTIONS) {
      expect(screen.getByTestId(action)).toHaveTextContent(String(labels[action]));
    }
  });
});

it('an action the API does not list (an older record) reads as its words', () => {
  renderLabels('fr', ['offer_status_changed']);

  expect(isAdminAction('offer_status_changed')).toBe(false);
  expect(screen.getByTestId('offer_status_changed')).toHaveTextContent('offer status changed');
});

it('a property every object has is not an action', () => {
  expect(isAdminAction('toString')).toBe(false);
  expect(isAdminAction('constructor')).toBe(false);
});

// ─── What an entry is about ──────────────────────────────────────────────────

function TargetTypes({ types }: { types: readonly string[] }) {
  const label = useAuditTargetTypeLabel();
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

describe.each(LOCALES)('target types in %s', locale => {
  const labels = MESSAGES[locale].dashboard.adminShared.targetTypes as Record<string, unknown>;

  it('labels exactly the target types the API documents', () => {
    expect(Object.keys(labels).sort()).toEqual([...AUDIT_TARGET_TYPES].sort());
  });

  it('shows each target type as its label', () => {
    render(
      <NextIntlClientProvider
        locale={locale}
        messages={MESSAGES[locale]}
        onError={error => intlErrors.push(error)}
      >
        <TargetTypes types={AUDIT_TARGET_TYPES} />
      </NextIntlClientProvider>,
    );

    for (const type of AUDIT_TARGET_TYPES) {
      expect(screen.getByTestId(type)).toHaveTextContent(String(labels[type]));
    }
  });
});
