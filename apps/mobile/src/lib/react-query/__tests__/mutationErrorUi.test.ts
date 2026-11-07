/**
 * A mutation whose caller shows its own failure message opts out of the
 * generic one: one failure, one toast. The app's real mutation cache runs; the
 * failure is still logged either way.
 */
import { MutationObserver } from '@tanstack/react-query';

import { ErrorHandler } from '@/utils/errorHandler';
import { Logger } from '@/utils/logger';

import { OWN_ERROR_UI_META } from '../mutationMeta';
import { createAppQueryClient } from '../queryClient';

jest.mock('@/utils/toast', () => ({ showErrorToast: jest.fn() }));
jest.mock('@/utils/logger', () => ({
  Logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

const fail = () => Promise.reject(new Error('500'));

let handle: jest.SpyInstance;
beforeEach(() => {
  jest.clearAllMocks();
  handle = jest.spyOn(ErrorHandler, 'handle').mockResolvedValue(undefined);
});
afterEach(() => handle.mockRestore());

describe('the mutation cache on a failure', () => {
  it.each([
    ['without meta', undefined],
    ['with other meta', { source: 'x' }],
    ['with the flag not true', { ownErrorUi: 'yes' }],
  ])('a mutation %s still reaches ErrorHandler, and is logged', async (_label, meta) => {
    const client = createAppQueryClient();
    const observer = new MutationObserver(client, {
      mutationKey: ['other'],
      mutationFn: fail,
      retry: false,
      ...(meta !== undefined && { meta }),
    });
    await observer.mutate().catch(() => undefined);

    expect(handle).toHaveBeenCalledTimes(1);
    expect(handle).toHaveBeenCalledWith(expect.any(Error), {
      context: 'TanStack Mutation',
      mutationKey: ['other'],
    });
    expect(Logger.error).toHaveBeenCalledWith(
      'Mutation error',
      { mutationKey: ['other'] },
      expect.any(Error),
    );
  });

  it('a mutation that shows its own message skips ErrorHandler, and is still logged', async () => {
    const client = createAppQueryClient();
    const observer = new MutationObserver(client, {
      mutationKey: ['own'],
      mutationFn: fail,
      retry: false,
      meta: OWN_ERROR_UI_META,
    });
    await observer.mutate().catch(() => undefined);

    expect(handle).not.toHaveBeenCalled();
    expect(Logger.error).toHaveBeenCalledWith(
      'Mutation error',
      { mutationKey: ['own'] },
      expect.any(Error),
    );
  });
});
