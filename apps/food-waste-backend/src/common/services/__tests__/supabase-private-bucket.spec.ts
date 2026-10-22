/**
 * The startup check of the private bucket (order issue photos). Every branch
 * logs and resolves: a missing or public bucket must show in the boot log,
 * and must never stop the app from starting. The Supabase client is the only
 * stand-in.
 */
import { Logger } from '@nestjs/common';

import { SupabaseStorageService } from '../supabase-storage.service';

describe('SupabaseStorageService.verifyPrivateBucket', () => {
  let errorLog: jest.SpyInstance;
  let infoLog: jest.SpyInstance;

  beforeEach(() => {
    errorLog = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    infoLog = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => jest.restoreAllMocks());

  const config = (values: Record<string, string> = {}) => ({
    get: (key: string, fallback?: unknown) => values[key] ?? fallback,
  });

  /** A configured service whose client answers getBucket with `answer`. */
  const configured = (getBucket: jest.Mock, bucket?: string) => {
    const service = new SupabaseStorageService(
      config(bucket ? { SUPABASE_PRIVATE_BUCKET: bucket } : {}) as never,
    );
    Object.assign(service, { supabase: { storage: { getBucket } }, initialized: true });
    return service;
  };

  it('skips the check when Supabase is not configured', async () => {
    const service = new SupabaseStorageService(config() as never);
    service.onModuleInit(); // no SUPABASE_URL: warns and stays uninitialised

    await expect(service.verifyPrivateBucket()).resolves.toBe('not-configured');
    expect(errorLog).not.toHaveBeenCalled();
  });

  it('a private bucket that exists is fine', async () => {
    const getBucket = jest.fn().mockResolvedValue({
      data: { id: 'private-uploads', public: false },
      error: null,
    });

    await expect(configured(getBucket).verifyPrivateBucket()).resolves.toBe('ok');
    expect(getBucket).toHaveBeenCalledWith('private-uploads');
    expect(errorLog).not.toHaveBeenCalled();
    expect(infoLog).toHaveBeenCalledWith(expect.stringContaining('private-uploads'));
  });

  it('a missing bucket is a clear error naming it and the variable', async () => {
    const getBucket = jest.fn().mockResolvedValue({
      data: null,
      error: { message: 'Bucket not found' },
    });

    await expect(configured(getBucket, 'issue-photos').verifyPrivateBucket()).resolves.toBe(
      'missing',
    );
    expect(getBucket).toHaveBeenCalledWith('issue-photos');
    expect(errorLog).toHaveBeenCalledWith(
      expect.stringMatching(/"issue-photos".*SUPABASE_PRIVATE_BUCKET.*Bucket not found/),
    );
  });

  it('a public bucket is an error: the photos are personal data', async () => {
    const getBucket = jest.fn().mockResolvedValue({
      data: { id: 'private-uploads', public: true },
      error: null,
    });

    await expect(configured(getBucket).verifyPrivateBucket()).resolves.toBe('public');
    expect(errorLog).toHaveBeenCalledWith(expect.stringContaining('PUBLIC'));
  });

  it('an unreachable Supabase is logged, never thrown', async () => {
    const getBucket = jest.fn().mockRejectedValue(new Error('fetch failed'));

    await expect(configured(getBucket).verifyPrivateBucket()).resolves.toBe('unreachable');
    expect(errorLog).toHaveBeenCalledWith(expect.stringContaining('fetch failed'));
  });

  it('runs at bootstrap without making boot wait for Supabase', () => {
    let answer: (value: unknown) => void = () => undefined;
    const getBucket = jest.fn(async () => {
      const result = await new Promise(resolve => {
        answer = resolve;
      });
      return result;
    });
    const service = configured(getBucket);

    // Synchronous: returns before getBucket has answered.
    expect(service.onApplicationBootstrap()).toBeUndefined();
    expect(getBucket).toHaveBeenCalledTimes(1);
    answer({ data: { public: false }, error: null });
  });
});
