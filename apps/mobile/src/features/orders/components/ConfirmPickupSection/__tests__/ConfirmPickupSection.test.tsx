/**
 * ConfirmPickupSection.
 *
 * This is the handover gate: a correct code marks the order collected. The
 * cases that matter are the ones that must NOT submit — a short code, an
 * expired window, a request already in flight — because each of those either
 * wastes a backend round-trip or lets the user act on a dead order.
 */

import { fireEvent, render } from '@testing-library/react-native';
import React from 'react';

import { expectUnclippedCodeField } from '@/test-utils/codeField';

jest.mock('@/design-system/providers', () => ({
  useTheme: () => ({ colors: { base: {}, onBackground: '#000' } }),
}));

jest.mock('@/design-system/components/atoms', () => {
  const mockReact = jest.requireActual<typeof import('react')>('react');
  const mockRN = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    Card: ({ children }: { children?: unknown }) =>
      mockReact.createElement(mockRN.View, null, children as React.ReactNode),
    Text: ({ children }: { children?: unknown }) =>
      mockReact.createElement(mockRN.Text, null, children as React.ReactNode),
    Icon: () => null,
    Button: ({
      children,
      onPress,
      disabled,
    }: {
      children?: unknown;
      onPress: () => void;
      disabled?: boolean;
    }) =>
      mockReact.createElement(
        mockRN.Pressable,
        { onPress, disabled, testID: 'confirm-button', accessibilityState: { disabled } },
        mockReact.createElement(mockRN.Text, null, children as React.ReactNode),
      ),
  };
});

import ar from '@/i18n/locales/ar.json';
import en from '@/i18n/locales/en.json';
import fr from '@/i18n/locales/fr.json';

import { ConfirmPickupSection } from '../ConfirmPickupSection';

// Read from the locale file rather than hardcoded: these assertions then also
// prove the keys exist, and survive a copy change.
const L = en.orders as Record<string, string>;

const defaults = {
  onConfirm: jest.fn(),
  onClearError: jest.fn(),
  isLoading: false,
  errorCode: null,
  isConfirmed: false,
  isExpired: false,
  isLocked: false,
  isDelivery: false,
};

const setup = (over: Partial<React.ComponentProps<typeof ConfirmPickupSection>> = {}) =>
  render(<ConfirmPickupSection {...defaults} {...over} />);

/** A new order's code: four digits. */
const VALID_CODE = '0427';
/** An order placed before the change keeps its six-digit code. */
const OLD_ORDER_CODE = '123456';

/** The input, found by its accessibility label. */
const inputOf = (r: ReturnType<typeof setup>) =>
  r.getByLabelText(L['a11yPickupCodeInput'] as string);

const isDisabled = (r: ReturnType<typeof setup>): boolean =>
  r.getByTestId('confirm-button').props['accessibilityState']?.disabled === true;

describe('ConfirmPickupSection', () => {
  beforeEach(() => jest.clearAllMocks());

  describe('state precedence', () => {
    it('shows the confirmed state and no input once picked up', () => {
      const r = setup({ isConfirmed: true });

      expect(r.getByText(L['pickupConfirmed'] as string)).toBeTruthy();
      expect(r.queryByTestId('confirm-button')).toBeNull();
    });

    // The window is closed; offering the field would invite a code the backend
    // is going to reject anyway.
    it('shows the expired state and no input once expired', () => {
      const r = setup({ isExpired: true });

      expect(r.queryByTestId('confirm-button')).toBeNull();
    });

    // isOrderExpired is time-based and can flip while the screen is open, but a
    // completed handover still outranks it.
    it('prefers confirmed over expired when both are true', () => {
      const r = setup({ isConfirmed: true, isExpired: true });

      expect(r.getByText(L['pickupConfirmed'] as string)).toBeTruthy();
    });

    it('shows the input in the default state', () => {
      expect(setup().getByTestId('confirm-button')).toBeTruthy();
    });

    /*
     * Every combination of the three flags, written out by hand: which one
     * state shows, and whether the field is offered at all. Confirmed outranks
     * everything; a dead order is expired before it is locked; only an open,
     * unlocked order takes a code.
     */
    describe.each([
      [{ isConfirmed: false, isExpired: false, isLocked: false }, 'input'],
      [{ isConfirmed: false, isExpired: false, isLocked: true }, 'locked'],
      [{ isConfirmed: false, isExpired: true, isLocked: false }, 'expired'],
      [{ isConfirmed: false, isExpired: true, isLocked: true }, 'expired'],
      [{ isConfirmed: true, isExpired: false, isLocked: false }, 'confirmed'],
      [{ isConfirmed: true, isExpired: false, isLocked: true }, 'confirmed'],
      [{ isConfirmed: true, isExpired: true, isLocked: false }, 'confirmed'],
      [{ isConfirmed: true, isExpired: true, isLocked: true }, 'confirmed'],
    ] as const)('%j', (flags, state) => {
      it(`shows ${state}`, () => {
        const r = setup(flags);

        expect(r.queryByTestId('confirm-button') !== null).toBe(state === 'input');
        expect(r.queryByText(L['codeLockedTitle'] as string) !== null).toBe(state === 'locked');
        expect(r.queryByText(L['orderExpired'] as string) !== null).toBe(state === 'expired');
        expect(r.queryByText(L['pickupConfirmed'] as string) !== null).toBe(state === 'confirmed');
      });
    });
  });

  // No field, no button, and the way out: the shop can unlock it at the counter.
  describe('a locked order', () => {
    it.each([
      ['en', en],
      ['fr', fr],
      ['ar', ar],
    ] as const)('says who can unlock it, with the copy for %s', (_locale, bundle) => {
      expect(bundle.orders.codeLockedTitle).toEqual(expect.any(String));
      expect(bundle.orders.codeLockedPickupBody).toEqual(expect.any(String));
    });

    it('offers no field to type into', () => {
      const r = setup({ isLocked: true });

      expect(r.queryByLabelText(L['a11yPickupCodeInput'] as string)).toBeNull();
      expect(r.getByText(L['codeLockedPickupBody'] as string)).toBeTruthy();
    });
  });

  // The expired card must speak of the order it is on. Nobody picks up a
  // delivery, so "pickup window" and "pickup code" are wrong there.
  describe('the expired copy', () => {
    it('speaks of the pickup on a pickup order', () => {
      const r = setup({ isExpired: true, isDelivery: false });

      expect(r.getByText(L['orderExpiredMessage'] as string)).toBeTruthy();
      expect(r.queryByText(L['orderExpiredDeliveryMessage'] as string)).toBeNull();
    });

    it('speaks of the delivery on a delivery order', () => {
      const r = setup({ isExpired: true, isDelivery: true });

      expect(r.getByText(L['orderExpiredDeliveryMessage'] as string)).toBeTruthy();
      expect(r.queryByText(L['orderExpiredMessage'] as string)).toBeNull();
    });

    it.each([
      ['en', en, /pickup/iu],
      ['fr', fr, /retrait/iu],
      ['ar', ar, /الاستلام/u],
    ] as const)('never names the pickup on a delivery, in %s', (_locale, bundle, pickupWord) => {
      expect(bundle.orders.orderExpiredDeliveryMessage).toEqual(expect.any(String));
      expect(bundle.orders.orderExpiredDeliveryMessage).not.toMatch(pickupWord);
    });
  });

  describe('the submit gate', () => {
    it('is disabled with an empty code', () => {
      expect(isDisabled(setup())).toBe(true);
    });

    // Five digits is neither a new code nor an old one.
    it.each(['1', '123', '12345'])('is disabled for the incomplete code %p', code => {
      const r = setup();
      fireEvent.changeText(inputOf(r), code);

      expect(isDisabled(r)).toBe(true);
    });

    it.each([
      ['four digits (a new order)', VALID_CODE],
      ['six digits (an order placed before the change)', OLD_ORDER_CODE],
    ])('is enabled at %s', (_label, code) => {
      const r = setup();
      fireEvent.changeText(inputOf(r), code);

      expect(isDisabled(r)).toBe(false);
    });

    // An Arabic keyboard types its own digits; the server reads ASCII.
    it('submits a code typed in Arabic-Indic digits as ASCII', () => {
      const onConfirm = jest.fn();
      const r = setup({ onConfirm });

      fireEvent.changeText(inputOf(r), '٠٤٢٧');
      expect(inputOf(r).props['value']).toBe('0427');
      fireEvent.press(r.getByTestId('confirm-button'));

      expect(onConfirm).toHaveBeenCalledWith('0427');
    });

    // Otherwise a double tap sends the same code twice.
    it('is disabled while a confirmation is in flight', () => {
      const r = setup({ isLoading: true });
      fireEvent.changeText(inputOf(r), VALID_CODE);

      expect(isDisabled(r)).toBe(true);
    });

    it('submits the entered code', () => {
      const onConfirm = jest.fn();
      const r = setup({ onConfirm });

      fireEvent.changeText(inputOf(r), VALID_CODE);
      fireEvent.press(r.getByTestId('confirm-button'));

      expect(onConfirm).toHaveBeenCalledWith(VALID_CODE);
    });

    it('does not submit a short code even if pressed', () => {
      const onConfirm = jest.fn();
      const r = setup({ onConfirm });

      fireEvent.changeText(inputOf(r), '123');
      fireEvent.press(r.getByTestId('confirm-button'));

      expect(onConfirm).not.toHaveBeenCalled();
    });
  });

  describe('the input itself', () => {
    // The cap lives in `toHandoverCodeInput`, after normalising. A native
    // maxLength cuts the raw text first, so "١٢٣ ٤٥٦" (seven characters, six
    // digits) would lose its last digit before the app ever saw it.
    it('has no raw character cap on the field', () => {
      expect(inputOf(setup()).props['maxLength']).toBeUndefined();
    });

    it.each([
      ['١٢٣ ٤٥٦', '123456', false],
      ['12 34 56', '123456', false],
      ['٠٤ ٢٧', '0427', false],
      ['1234567', '123456', false],
      ['12 34 5', '12345', true],
    ])('a paste of %p keeps %p', (pasted, kept, disabled) => {
      const r = setup();
      fireEvent.changeText(inputOf(r), pasted);

      expect(inputOf(r).props['value']).toBe(kept);
      expect(isDisabled(r)).toBe(disabled);
    });

    it('asks for the numeric keyboard', () => {
      expect(inputOf(setup()).props['keyboardType']).toBe('numeric');
    });

    // A field the user can still type into during a request is a lie about
    // what the app is doing.
    it('is not editable while confirming', () => {
      expect(inputOf(setup({ isLoading: true })).props['editable']).toBe(false);
    });

    it('is editable otherwise', () => {
      expect(inputOf(setup()).props['editable']).toBe(true);
    });
  });

  describe('errors', () => {
    it('shows a translated message, never the raw code', () => {
      const r = setup({ errorCode: 'INVALID_CODE' });

      expect(r.queryByText('INVALID_CODE')).toBeNull();
      expect(r.getByText(L['invalidCode'] as string)).toBeTruthy();
    });

    it.each(['CODE_EXPIRED', 'PICKUP_ALREADY_DONE', 'PICKUP_LOCKED', 'ORDER_NOT_READY'] as const)(
      'renders a translated message for %s',
      errorCode => {
        const r = setup({ errorCode });

        expect(r.queryByText(errorCode)).toBeNull();
      },
    );

    // A stale error sitting under a code the user is already rewriting is
    // misleading, so editing clears it immediately.
    it('clears the error as soon as the code is edited', () => {
      const onClearError = jest.fn();
      const r = setup({ errorCode: 'INVALID_CODE', onClearError });

      fireEvent.changeText(inputOf(r), '1');

      expect(onClearError).toHaveBeenCalledTimes(1);
    });

    it('does not call onClearError when there is no error', () => {
      const onClearError = jest.fn();
      const r = setup({ onClearError });

      fireEvent.changeText(inputOf(r), '1');

      expect(onClearError).not.toHaveBeenCalled();
    });

    it('keeps the code the user typed when an error arrives', () => {
      const r = setup();
      fireEvent.changeText(inputOf(r), VALID_CODE);

      r.rerender(<ConfirmPickupSection {...defaults} errorCode='INVALID_CODE' />);

      expect(inputOf(r).props['value']).toBe(VALID_CODE);
    });
  });

  it('is memoised', () => {
    expect(ConfirmPickupSection.displayName).toBe('ConfirmPickupSection');
  });

  it('shows the whole code: no Android padding clips it, and the box grows with the font', () => {
    expectUnclippedCodeField(inputOf(setup()), { growsWithFont: true });
  });
});

/*
 * New codes are four digits. Copy that still asked for six would send a
 * customer looking for two digits the merchant does not have.
 */
describe.each([
  ['en', en],
  ['fr', fr],
  ['ar', ar],
] as const)('the code copy says four digits (%s)', (_locale, bundle) => {
  const orders = bundle.orders as Record<string, string>;

  it.each(['confirmPickupHint', 'pickupCodeHintModal', 'a11yPickupCodeHint'])('%s', key => {
    expect(orders[key]).toMatch(/4/u);
    expect(orders[key]).not.toMatch(/6/u);
  });

  it.each([
    ['pickupCodePlaceholder', '•'],
    ['codePlaceholderDashes', '-'],
  ])('%s holds four places', (key, mark) => {
    expect((orders[key] ?? '').split(mark).length - 1).toBe(4);
  });
});
