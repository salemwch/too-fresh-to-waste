/** The report helper loads the service lazily and never throws to its caller. */

const mockReportIfChanged = jest.fn();
jest.mock('@/services/NotificationService', () => ({
  notificationService: { reportOsPermissionIfChanged: () => mockReportIfChanged() },
}));

const mockWarn = jest.fn();
jest.mock('@/utils/logger', () => ({
  Logger: { info: jest.fn(), warn: (...a: unknown[]) => mockWarn(...a), error: jest.fn() },
}));

import { reportOsPermissionIfChanged } from '../osPermissionReport';

beforeEach(() => jest.clearAllMocks());

it('asks the service to report a change', async () => {
  mockReportIfChanged.mockResolvedValue(undefined);
  await reportOsPermissionIfChanged();
  expect(mockReportIfChanged).toHaveBeenCalledTimes(1);
  expect(mockWarn).not.toHaveBeenCalled();
});

it('logs a failed report instead of rejecting', async () => {
  mockReportIfChanged.mockRejectedValue(new Error('boom'));
  await expect(reportOsPermissionIfChanged()).resolves.toBeUndefined();
  expect(mockWarn).toHaveBeenCalledTimes(1);
});
