/**
 * "Report a problem": a report that keeps the order. Run for real down to the
 * HTTP client and the GPS helper, the two stubs: what is asserted is what
 * reaches `POST /drivers/orders/:id/reports`, and the copy the driver reads.
 *
 * The cases: a reason is required, OTHER needs the driver's own words, no GPS
 * means nothing is sent (with a way to try again), the per-order limit, any
 * other refusal, and a success that only tells the screen.
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import i18next from 'i18next';
import React from 'react';

import { ThemeProvider } from '@/design-system/providers';
import ar from '@/i18n/locales/ar.json';
import en from '@/i18n/locales/en.json';
import fr from '@/i18n/locales/fr.json';

import { REPORT_ERROR_KEYS, REPORT_REASONS } from '../../utils/driverReport';
import { DriverReportSheet } from '../DriverReportSheet';

const mockPost = jest.fn();
jest.mock('@/services/apiClient', () => ({
  apiClient: { post: (...args: unknown[]) => mockPost(...args) },
  unwrapBackendResponse: (response: { data: { data: unknown } }) => response.data.data,
}));

const mockPosition = jest.fn();
jest.mock('@/services/location/getCurrentPositionOnce', () => ({
  getCurrentPositionOnce: (...args: unknown[]) => mockPosition(...args),
}));

const d = en.driver;
const FIX = { latitude: 36.81, longitude: 10.18, accuracy: 12 };
const POINT = { lat: 36.81, lng: 10.18, accuracyMeters: 12 };
const REPORTS_URL = '/drivers/orders/order-9/reports';

let queryClient: QueryClient;

const renderSheet = (visible = true) => {
  const onSent = jest.fn();
  const onClose = jest.fn();
  const tree = (open: boolean) => (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <DriverReportSheet visible={open} orderId='order-9' onClose={onClose} onSent={onSent} />
      </ThemeProvider>
    </QueryClientProvider>
  );
  const utils = render(tree(visible));
  return { onSent, onClose, rerender: (open: boolean) => utils.rerender(tree(open)) };
};

const sendButton = () => screen.getByTestId('driver-report-send');
const isDisabled = () => sendButton().props['accessibilityState']?.disabled === true;
const choose = (reason: string) => fireEvent.press(screen.getByText(reason));
const noteField = () => {
  const field = screen
    .getAllByTestId('driver-report-note')
    .find(el => typeof el.props['onChangeText'] === 'function');
  if (!field) throw new Error('note field not found');
  return field;
};
const send = async () => {
  await act(async () => {
    fireEvent.press(sendButton());
  });
};
const errorText = () => screen.queryByTestId('driver-report-error');

beforeAll(() => {
  i18next.addResourceBundle('fr', 'translation', fr, true, true);
  i18next.addResourceBundle('ar', 'translation', ar, true, true);
});

beforeEach(() => {
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  mockPost.mockReset();
  mockPost.mockResolvedValue({ data: { data: { id: 'report-1' } } });
  mockPosition.mockReset();
  mockPosition.mockResolvedValue(FIX);
});

afterEach(async () => {
  queryClient.clear();
  await i18next.changeLanguage('en');
});

describe('choosing a reason', () => {
  it('sends nothing until a reason is chosen', async () => {
    renderSheet();

    expect(isDisabled()).toBe(true);
    await send();

    expect(mockPosition).not.toHaveBeenCalled();
    expect(mockPost).not.toHaveBeenCalled();
  });

  it('lists every reason, in en', () => {
    renderSheet();

    for (const reason of REPORT_REASONS) {
      expect(screen.getByText(d[`reportReason${reason}`])).toBeTruthy();
    }
  });

  it('sends a reason with no note, and the point', async () => {
    const { onSent } = renderSheet();

    choose(d.reportReasonSTORE_CLOSED);
    expect(isDisabled()).toBe(false);
    await send();

    expect(mockPost).toHaveBeenCalledTimes(1);
    expect(mockPost).toHaveBeenCalledWith(REPORTS_URL, { reason: 'STORE_CLOSED', ...POINT });
    await waitFor(() => expect(onSent).toHaveBeenCalledTimes(1));
  });

  it('sends an optional note, trimmed', async () => {
    renderSheet();

    choose(d.reportReasonITEMS_MISSING);
    expect(screen.getAllByText(d.problemNotesLabel).length).toBeGreaterThan(0);
    fireEvent.changeText(noteField(), '  two bags short  ');
    await send();

    expect(mockPost).toHaveBeenCalledWith(REPORTS_URL, {
      reason: 'ITEMS_MISSING',
      note: 'two bags short',
      ...POINT,
    });
  });
});

describe('OTHER needs a note', () => {
  it.each(['', '   '])('note %p: sends nothing', async note => {
    renderSheet();

    choose(d.reportReasonOTHER);
    expect(screen.getAllByText(d.reportNoteRequiredLabel).length).toBeGreaterThan(0);
    fireEvent.changeText(noteField(), note);

    expect(isDisabled()).toBe(true);
    await send();
    expect(mockPost).not.toHaveBeenCalled();
  });

  it('with words, sends them', async () => {
    renderSheet();

    choose(d.reportReasonOTHER);
    fireEvent.changeText(noteField(), 'Dog at the gate');
    await send();

    expect(mockPost).toHaveBeenCalledWith(REPORTS_URL, {
      reason: 'OTHER',
      note: 'Dog at the gate',
      ...POINT,
    });
  });

  it('leaving OTHER for another reason lifts the requirement', () => {
    renderSheet();

    choose(d.reportReasonOTHER);
    expect(isDisabled()).toBe(true);
    choose(d.reportReasonWRONG_ADDRESS);

    expect(isDisabled()).toBe(false);
  });
});

describe('no GPS fix: nothing is sent', () => {
  it.each([
    ['refused', { code: 1, message: 'denied' }, d.reportLocationDenied],
    ['none came', { code: 3, message: 'timeout' }, d.reportLocationFailed],
    ['location off', { code: 2, message: 'unavailable' }, d.reportLocationFailed],
  ])('%s: says so, offers to try again', async (_label, positionError, message) => {
    mockPosition.mockRejectedValue(positionError);
    const { onSent } = renderSheet();

    choose(d.reportReasonCUSTOMER_UNREACHABLE);
    await send();

    await waitFor(() => expect(errorText()).toBeTruthy());
    expect(mockPost).not.toHaveBeenCalled();
    expect(onSent).not.toHaveBeenCalled();
    expect(screen.getByText(message)).toBeTruthy();
    expect(screen.getByText(en.common.tryAgain)).toBeTruthy();
    expect(isDisabled()).toBe(false);
  });

  it('trying again with a fix sends the same answers', async () => {
    mockPosition.mockRejectedValueOnce({ code: 3, message: 'timeout' });
    const { onSent } = renderSheet();

    choose(d.reportReasonCUSTOMER_UNREACHABLE);
    await send();
    await waitFor(() => expect(errorText()).toBeTruthy());
    await send();

    expect(mockPost).toHaveBeenCalledTimes(1);
    expect(mockPost).toHaveBeenCalledWith(REPORTS_URL, {
      reason: 'CUSTOMER_UNREACHABLE',
      ...POINT,
    });
    await waitFor(() => expect(onSent).toHaveBeenCalledTimes(1));
    expect(errorText()).toBeNull();
  });
});

describe('refusals', () => {
  it('409: too many reports on this order, and no sending again', async () => {
    mockPost.mockRejectedValue({
      response: { status: 409, data: { code: 'DRIVER_REPORT_LIMIT_REACHED', message: 'raw' } },
    });
    const { onSent } = renderSheet();

    choose(d.reportReasonSTORE_CLOSED);
    await send();

    await waitFor(() => expect(screen.getByText(d.reportLimitReached)).toBeTruthy());
    expect(screen.queryByText('raw')).toBeNull();
    expect(onSent).not.toHaveBeenCalled();
    expect(isDisabled()).toBe(true);
  });

  it.each([
    ['404, the order moved on', { response: { status: 404, data: { message: 'raw' } } }],
    ['500', { response: { status: 500, data: { message: 'raw' } } }],
    ['no connection', { message: 'Network Error' }],
  ])('%s: the generic message, never the server text', async (_label, error) => {
    mockPost.mockRejectedValue(error);
    const { onSent } = renderSheet();

    choose(d.reportReasonSTORE_CLOSED);
    await send();

    await waitFor(() => expect(screen.getByText(d.reportFailedBody)).toBeTruthy());
    expect(screen.queryByText('raw')).toBeNull();
    expect(screen.queryByText('Network Error')).toBeNull();
    expect(onSent).not.toHaveBeenCalled();
    expect(isDisabled()).toBe(false);
  });
});

describe('success', () => {
  it('tells the screen once, closes nothing itself', async () => {
    const { onSent, onClose } = renderSheet();

    choose(d.reportReasonORDER_NOT_READY);
    await send();

    await waitFor(() => expect(onSent).toHaveBeenCalledTimes(1));
    expect(onClose).not.toHaveBeenCalled();
  });

  it('two taps in one frame file one report', async () => {
    renderSheet();

    choose(d.reportReasonORDER_NOT_READY);
    await act(async () => {
      fireEvent.press(sendButton());
      fireEvent.press(sendButton());
    });

    expect(mockPost).toHaveBeenCalledTimes(1);
  });

  it('opening again starts blank', async () => {
    mockPosition.mockRejectedValue({ code: 1, message: 'denied' });
    const { rerender } = renderSheet();
    choose(d.reportReasonOTHER);
    fireEvent.changeText(noteField(), 'x');
    await send();
    await waitFor(() => expect(errorText()).toBeTruthy());

    rerender(false);
    rerender(true);

    expect(errorText()).toBeNull();
    expect(screen.queryByTestId('driver-report-note')).toBeNull();
    expect(isDisabled()).toBe(true);
  });
});

describe('copy in every locale', () => {
  const keys = [
    'reportIssueTitle',
    'reportIssueSubtitle',
    'reportNoteRequiredLabel',
    'reportSentTitle',
    'reportSentBody',
    ...REPORT_REASONS.map(r => `reportReason${r}`),
    ...REPORT_ERROR_KEYS.map(k => k.replace('driver.', '')),
  ];

  it.each([
    ['en', en],
    ['fr', fr],
    ['ar', ar],
  ])('%s has every key as text', (_locale, messages) => {
    const driver = messages.driver as Record<string, unknown>;
    for (const key of keys) {
      expect([key, typeof driver[key]]).toEqual([key, 'string']);
      expect((driver[key] as string).length).toBeGreaterThan(0);
    }
  });

  it.each(['fr', 'ar'])('%s: the location message is translated', async locale => {
    await i18next.changeLanguage(locale);
    mockPosition.mockRejectedValue({ code: 1, message: 'denied' });
    renderSheet();

    choose(i18next.t('driver.reportReasonSTORE_CLOSED'));
    await send();

    await waitFor(() =>
      expect(screen.getByText(i18next.t('driver.reportLocationDenied'))).toBeTruthy(),
    );
    expect(i18next.t('driver.reportLocationDenied')).not.toBe(d.reportLocationDenied);
  });
});
