/**
 * WriteReviewSheet - every way a bag earns review points, with the link box.
 *
 * The points are the server's (`box.points`): each row shows its own once the
 * box answers, and none before, so the sheet never shows a number the server
 * did not send. The rules name both tags and the platforms.
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react-native';
import React from 'react';

import { ThemeProvider } from '@/design-system/providers';
import en from '@/i18n/locales/en.json';

import { WriteReviewSheet } from '../WriteReviewSheet';

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('@react-navigation/native', () => ({ useFocusEffect: () => undefined }));
jest.mock('@/lib/react-query', () => jest.requireActual('@/lib/react-query/hooks'));

let mockBox: unknown = null;
jest.mock('@/services/apiClient', () => ({
  apiClient: {
    get: () =>
      mockBox === null
        ? new Promise(() => undefined)
        : Promise.resolve({ data: { status: 200, message: 'ok', data: mockBox } }),
    post: jest.fn(),
  },
  unwrapBackendResponse: (r: { data: { data: unknown } }) => r.data.data,
}));
jest.mock('@/utils/toast', () => ({ showSuccessToast: jest.fn() }));

const wr = en.loyalty.writeReview;

let queryClient: QueryClient;
function renderSheet(onClose = jest.fn()) {
  render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <WriteReviewSheet visible onClose={onClose} />
      </ThemeProvider>
    </QueryClientProvider>,
  );
  return onClose;
}

beforeEach(() => {
  mockBox = null;
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});
afterEach(() => {
  queryClient.clear();
});

it('explains the three ways, both tags and the platforms', () => {
  renderSheet();

  for (const text of [
    wr.title,
    wr.rateTitle,
    wr.videoTitle,
    wr.videoBody,
    wr.photoTitle,
    wr.tagsTitle,
    wr.tagsOurs,
    wr.tagsShop,
    wr.platforms.instagram,
    wr.platforms.tiktok,
    wr.oneLink,
  ]) {
    expect(screen.getByText(text)).toBeTruthy();
  }
});

it('shows no points before the box answers, and the link box loading', () => {
  renderSheet();

  expect(screen.queryByText(/^\+\d+$/)).toBeNull();
  expect(screen.getByTestId('social-box-loading')).toBeTruthy();
});

it("shows each row the server's points", async () => {
  mockBox = { order: null, open: false, claim: null, points: { video: 35, photo: 20, review: 12 } };
  renderSheet();

  expect(await screen.findByText('+35')).toBeTruthy();
  expect(screen.getByText('+20')).toBeTruthy();
  expect(screen.getByText('+12')).toBeTruthy();
  expect(screen.getByText(en.loyalty.socialBox.noneTitle)).toBeTruthy();
});

it('"Got it" closes it', () => {
  const onClose = renderSheet();

  fireEvent.press(screen.getByText(wr.done));

  expect(onClose).toHaveBeenCalledTimes(1);
});
