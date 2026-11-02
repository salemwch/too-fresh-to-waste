/**
 * The engine admin's routes, as the backend declares them
 * (`notification-engine-admin.controller.ts`, `admin/notifications/engine`).
 * Every component suite mocks this service whole, so this is the only test
 * that runs the paths, the query names and the bodies.
 */
import { apiClient } from '@/lib/api-client';

import { notificationEngineService } from '../notification-engine.service';

jest.mock('@/lib/api-client', () => ({
  apiClient: { get: jest.fn(), put: jest.fn(), post: jest.fn() },
}));

const get = apiClient.get as jest.Mock;
const put = apiClient.put as jest.Mock;
const post = apiClient.post as jest.Mock;
const ENGINE = '/admin/notifications/engine';
const OFFER_ID = '6721f0aa11bb22cc33dd44ee';

beforeEach(() => {
  jest.resetAllMocks();
  const response = { data: { data: {} } };
  get.mockResolvedValue(response);
  put.mockResolvedValue(response);
  post.mockResolvedValue(response);
});

const SETTINGS = {
  types: { favorite_back: { enabled: true } },
  quietHours: { start: '22:00', end: '08:00' },
  maxPromotionalPerDay: 3,
  peoplePerBag: 3,
  waveIntervalMinutes: 10,
  maxWaves: 3,
  settleMinutes: 2,
  minMinutesBeforePickupEnds: 30,
  scarcityMaxLeft: 5,
};

describe('notificationEngineService', () => {
  it('reads and saves the settings', async () => {
    await notificationEngineService.getSettings();
    expect(get).toHaveBeenCalledWith(`${ENGINE}/settings`);
    const payload = { baseVersion: 4, reason: 'r', settings: SETTINGS };
    await notificationEngineService.saveSettings(payload);
    expect(put).toHaveBeenCalledWith(`${ENGINE}/settings`, payload);
  });

  it('reads the history with its limit and restores a version by number', async () => {
    await notificationEngineService.getHistory(20);
    expect(get).toHaveBeenCalledWith(`${ENGINE}/history`, { params: { limit: 20 } });
    await notificationEngineService.rollback(2, { baseVersion: 4, reason: 'r' });
    expect(post).toHaveBeenCalledWith(`${ENGINE}/rollback/2`, { baseVersion: 4, reason: 'r' });
  });

  it('asks the stats for a from / to range of Tunis days', async () => {
    await notificationEngineService.getStats('2026-10-04', '2026-11-02');
    expect(get).toHaveBeenCalledWith(`${ENGINE}/stats`, {
      params: { from: '2026-10-04', to: '2026-11-02' },
    });
  });

  it('reads and saves the favourite-back wording', async () => {
    await notificationEngineService.getCopy();
    expect(get).toHaveBeenCalledWith(`${ENGINE}/copy/favorite-back`);
    const payload = { baseVersion: 4, reason: 'r', copy: { en: { title: 'Hi' } } };
    await notificationEngineService.saveCopy(payload);
    expect(put).toHaveBeenCalledWith(`${ENGINE}/copy/favorite-back`, payload);
  });

  it('posts the draft to the examples preview and to one offer, with the cancel signal', async () => {
    const draft = { en: { title: 'Hi' } };
    const signal = new AbortController().signal;
    await notificationEngineService.previewExamples(draft, signal);
    expect(post).toHaveBeenCalledWith(
      `${ENGINE}/copy/favorite-back/preview`,
      { copy: draft },
      { signal },
    );
    await notificationEngineService.previewOffer(OFFER_ID, draft);
    expect(post).toHaveBeenLastCalledWith(
      `${ENGINE}/copy/favorite-back/preview/${OFFER_ID}`,
      { copy: draft },
      {},
    );
  });

  it('hands back the client response as it came, and passes a failure through', async () => {
    const response = { data: { data: { version: 4 } } };
    get.mockResolvedValueOnce(response);
    await expect(notificationEngineService.getSettings()).resolves.toBe(response);
    const failure = new Error('Network Error');
    get.mockRejectedValueOnce(failure);
    await expect(notificationEngineService.getCopy()).rejects.toBe(failure);
  });
});
