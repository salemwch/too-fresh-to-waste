/**
 * Heroes Wall consent at the point it leaves the app.
 *
 * `showPhoto` only exists inside `optedIn`. The Privacy screen already sends
 * `showPhoto: false` with every opt-out, so a screen test cannot tell whether
 * this normaliser works: the two would mask each other. Pinned here on its own,
 * against every combination, so a regression in either layer is caught by
 * the layer's own test.
 */

const mockPatch = jest.fn();
jest.mock('@/services/apiClient', () => ({
  apiClient: { patch: (...a: unknown[]) => mockPatch(...a), get: jest.fn() },
  unwrapBackendResponse: (r: { data: { data: unknown } }) => r.data.data,
}));

import { leaderboardService, normaliseHeroWallChoice } from '../leaderboardService';

describe('normaliseHeroWallChoice', () => {
  it.each([
    [
      { optedIn: true, showPhoto: true },
      { optedIn: true, showPhoto: true },
    ],
    [
      { optedIn: true, showPhoto: false },
      { optedIn: true, showPhoto: false },
    ],
    [
      { optedIn: false, showPhoto: false },
      { optedIn: false, showPhoto: false },
    ],
    // The forbidden state: off with a photo becomes plain off.
    [
      { optedIn: false, showPhoto: true },
      { optedIn: false, showPhoto: false },
    ],
  ])('%j -> %j', (choice, expected) => {
    expect(normaliseHeroWallChoice(choice)).toEqual(expected);
  });

  it('does not change the choice it was given', () => {
    const choice = { optedIn: false, showPhoto: true };
    normaliseHeroWallChoice(choice);
    expect(choice).toEqual({ optedIn: false, showPhoto: true });
  });
});

describe('leaderboardService.updateHeroWallConsent', () => {
  beforeEach(() => {
    mockPatch.mockReset();
  });

  it('never sends off + photo, even when asked to', async () => {
    mockPatch.mockResolvedValue({
      data: { status: 200, data: { optedIn: false, showPhoto: false, optedInAt: null } },
    });

    await leaderboardService.updateHeroWallConsent({ optedIn: false, showPhoto: true });

    expect(mockPatch).toHaveBeenCalledWith('/loyalty/hero-wall', {
      optedIn: false,
      showPhoto: false,
    });
  });

  it("returns the server's consent from the envelope", async () => {
    const stored = { optedIn: true, showPhoto: true, optedInAt: '2026-10-15T10:00:00.000Z' };
    mockPatch.mockResolvedValue({ data: { status: 200, data: stored } });

    const result = await leaderboardService.updateHeroWallConsent({
      optedIn: true,
      showPhoto: true,
    });

    expect(result).toEqual(stored);
  });

  it('rejects when the request fails, so the caller can roll back', async () => {
    mockPatch.mockRejectedValue(new Error('Network Error'));

    await expect(
      leaderboardService.updateHeroWallConsent({ optedIn: true, showPhoto: false }),
    ).rejects.toThrow('Network Error');
  });
});
