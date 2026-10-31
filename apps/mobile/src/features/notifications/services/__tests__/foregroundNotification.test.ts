/**
 * A push while the app is open: a toast, and a tap on it takes the shared tap
 * path (report the open, then navigate), like a background or cold-start tap.
 */

const mockShow = jest.fn();
const mockHide = jest.fn();
jest.mock('react-native-toast-message', () => ({
  __esModule: true,
  default: { show: (...a: unknown[]) => mockShow(...a), hide: () => mockHide() },
}));

const mockOpen = jest.fn();
jest.mock('../notificationTap', () => ({
  openFromNotification: (...a: unknown[]) => mockOpen(...a),
}));

const mockError = jest.fn();
jest.mock('@/utils/logger', () => ({
  Logger: {
    info: jest.fn(),
    warn: jest.fn(),
    debug: jest.fn(),
    error: (...a: unknown[]) => mockError(...a),
  },
}));

import { showForegroundNotification } from '../foregroundNotification';

interface ToastArgs {
  type: string;
  text1: string;
  text2?: string;
  visibilityTime: number;
  onPress: () => void;
}
const shown = (): ToastArgs => mockShow.mock.calls[0]![0] as ToastArgs;

const DATA = {
  trigger: 'favorite_back',
  offerId: 'fedcba9876543210fedcba98',
  sendId: '0123456789abcdef01234567',
};

beforeEach(() => jest.clearAllMocks());

it('shows an info toast with the title and body, and does not navigate by itself', () => {
  showForegroundNotification(DATA, 'Back in stock', '2 bags at 7.00 TND');
  expect(shown()).toEqual(
    expect.objectContaining({ type: 'info', text1: 'Back in stock', text2: '2 bags at 7.00 TND' }),
  );
  expect(mockOpen).not.toHaveBeenCalled();
});

it('leaves out an empty body', () => {
  showForegroundNotification(DATA, 'Title', '');
  expect(shown()).not.toHaveProperty('text2');
});

it('a tap opens through the shared tap path (open reported, then navigation) and hides it', () => {
  showForegroundNotification(DATA, 'Title', 'Body');
  shown().onPress();
  expect(mockOpen).toHaveBeenCalledWith(DATA);
  expect(mockHide).toHaveBeenCalledTimes(1);
});

it('a tap that fails is logged and still hides the toast', () => {
  mockOpen.mockImplementationOnce(() => {
    throw new Error('navigator not ready');
  });
  showForegroundNotification(DATA, 'Title', 'Body');
  expect(() => shown().onPress()).not.toThrow();
  expect(mockError).toHaveBeenCalledTimes(1);
  expect(mockHide).toHaveBeenCalledTimes(1);
});
