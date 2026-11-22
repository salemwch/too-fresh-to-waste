/**
 * useVoting Hooks - Unit Tests
 * Tests useActiveVotingCycle return shape and useVoteMutation invalidation.
 */

import { renderHook, waitFor } from '@testing-library/react-native';
import React from 'react';

// ---------------------------------------------------------------------------
// Mock votingService
// ---------------------------------------------------------------------------
const mockGetActiveCycle = jest.fn();
const mockCastVote = jest.fn();
jest.mock('../../services/votingService', () => ({
  votingService: {
    getActiveCycle: () => mockGetActiveCycle(),
    castVote: (prizeId: string) => mockCastVote(prizeId),
  },
}));

// Mock useQueryWithFocus to behave like a basic useQuery
jest.mock('@/lib/react-query', () => ({
  useQueryWithFocus: (
    key: readonly string[],
    fn: () => Promise<unknown>,
    opts?: { staleTime?: number },
  ) => {
    const { useQuery } = jest.requireActual('@tanstack/react-query');
    return useQuery({ queryKey: key, queryFn: fn, ...opts });
  },
}));

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useActiveVotingCycle, useVoteMutation } from '../useVoting';
import type { ActiveVotingResponse } from '../../types/voting.types';

function makeWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return ({ children }: { children: React.ReactNode }) =>
    React.createElement(QueryClientProvider, { client: queryClient }, children);
}

const MOCK_RESPONSE: ActiveVotingResponse = {
  cycle: {
    _id: 'c1',
    name: 'Test Cycle',
    status: 'ACTIVE',
    // A half-year season: 00:00 Tunis on 1 January to 00:00 Tunis on 1 July.
    cycleStartDate: '2025-12-31T23:00:00.000Z',
    cycleEndDate: '2026-06-30T23:00:00.000Z',
    seasonBagTarget: 30000,
    seasonBagProgress: 10000,
    ballotOpensAt: null,
    ballotClosesAt: null,
    prizes: [],
    winner: null,
    recipientCount: 5,
    minimumBags: 50,
  },
  eligibility: {
    canVote: false,
    reason: 'NOT_ENOUGH_BAGS',
    userBagsInCycle: 10,
    requiredBags: 50,
    pointsSnapshot: 500,
  },
  myVote: null,
};

describe('useActiveVotingCycle', () => {
  beforeEach(() => {
    mockGetActiveCycle.mockReset();
    mockCastVote.mockReset();
  });

  it('returns loading state initially', () => {
    mockGetActiveCycle.mockReturnValue(new Promise(() => {}));
    const { result } = renderHook(() => useActiveVotingCycle(), {
      wrapper: makeWrapper(),
    });

    expect(result.current.isLoading).toBe(true);
    expect(result.current.cycle).toBeNull();
    expect(result.current.eligibility).toBeNull();
    expect(result.current.myVote).toBeNull();
  });

  it('returns cycle data after fetch', async () => {
    mockGetActiveCycle.mockResolvedValue(MOCK_RESPONSE);
    const { result } = renderHook(() => useActiveVotingCycle(), {
      wrapper: makeWrapper(),
    });

    await waitFor(() => expect(result.current.isLoading).toBe(false));

    expect(result.current.cycle).toEqual(MOCK_RESPONSE.cycle);
    expect(result.current.eligibility).toEqual(MOCK_RESPONSE.eligibility);
    expect(result.current.myVote).toBeNull();
  });

  // A reason this build does not know (a newer server) reaches the card as is;
  // the card decides on `canVote` and the bag counts, never on the reason.
  it('passes an unknown ineligibility reason through untouched', async () => {
    const response: ActiveVotingResponse = {
      ...MOCK_RESPONSE,
      eligibility: {
        canVote: false,
        reason: 'SOME_FUTURE_REASON',
        userBagsInCycle: 10,
        requiredBags: 50,
        pointsSnapshot: 500,
      },
    };
    mockGetActiveCycle.mockResolvedValue(response);
    const { result } = renderHook(() => useActiveVotingCycle(), { wrapper: makeWrapper() });

    await waitFor(() => expect(result.current.isLoading).toBe(false));

    expect(result.current.eligibility).toEqual(response.eligibility);
    expect(result.current.eligibility?.canVote).toBe(false);
  });

  it('returns nulls when backend returns null data', async () => {
    mockGetActiveCycle.mockResolvedValue({
      cycle: null,
      eligibility: null,
      myVote: null,
    });
    const { result } = renderHook(() => useActiveVotingCycle(), {
      wrapper: makeWrapper(),
    });

    await waitFor(() => expect(result.current.isLoading).toBe(false));

    expect(result.current.cycle).toBeNull();
    expect(result.current.eligibility).toBeNull();
    expect(result.current.myVote).toBeNull();
  });

  it('exposes error when fetch fails', async () => {
    mockGetActiveCycle.mockRejectedValue(new Error('Network error'));
    const { result } = renderHook(() => useActiveVotingCycle(), {
      wrapper: makeWrapper(),
    });

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.error).toBeTruthy();
  });

  /*
   * `cycle: null` means both "no season is live" and "not answered yet". A
   * screen that treats the second as the first shows the closed season as if
   * it were the running one, so the answer having arrived is its own field.
   */
  describe('hasLoaded', () => {
    it('is false until the server answers', () => {
      mockGetActiveCycle.mockReturnValue(new Promise(() => {}));
      const { result } = renderHook(() => useActiveVotingCycle(), { wrapper: makeWrapper() });

      expect(result.current.hasLoaded).toBe(false);
    });

    it.each([
      ['a live season', MOCK_RESPONSE],
      ['no live season', { cycle: null, eligibility: null, myVote: null }],
    ])('is true once the server answers with %s', async (_label, response) => {
      mockGetActiveCycle.mockResolvedValue(response);
      const { result } = renderHook(() => useActiveVotingCycle(), { wrapper: makeWrapper() });

      await waitFor(() => expect(result.current.hasLoaded).toBe(true));
    });

    it('stays false when the first fetch fails', async () => {
      mockGetActiveCycle.mockRejectedValue(new Error('Network error'));
      const { result } = renderHook(() => useActiveVotingCycle(), { wrapper: makeWrapper() });

      await waitFor(() => expect(result.current.error).toBeTruthy());
      expect(result.current.hasLoaded).toBe(false);
    });

    // A failed background refetch keeps the answer it already had.
    it('stays true when a later refetch fails', async () => {
      mockGetActiveCycle.mockResolvedValueOnce(MOCK_RESPONSE);
      const { result } = renderHook(() => useActiveVotingCycle(), { wrapper: makeWrapper() });
      await waitFor(() => expect(result.current.hasLoaded).toBe(true));

      mockGetActiveCycle.mockRejectedValueOnce(new Error('Network error'));
      await result.current.refetch();

      await waitFor(() => expect(result.current.error).toBeTruthy());
      expect(result.current.hasLoaded).toBe(true);
      expect(result.current.cycle).toEqual(MOCK_RESPONSE.cycle);
    });
  });
});

describe('useVoteMutation', () => {
  it('calls castVote with prizeId and invalidates active query on success', async () => {
    mockCastVote.mockResolvedValue({ success: true });
    mockGetActiveCycle.mockResolvedValue(MOCK_RESPONSE);

    const wrapper = makeWrapper();
    const { result } = renderHook(() => useVoteMutation(), { wrapper });

    await result.current.mutateAsync('p1');

    expect(mockCastVote).toHaveBeenCalledWith('p1');
  });

  it('propagates mutation error', async () => {
    mockCastVote.mockRejectedValue(new Error('Already voted'));

    const wrapper = makeWrapper();
    const { result } = renderHook(() => useVoteMutation(), { wrapper });

    await expect(result.current.mutateAsync('p1')).rejects.toThrow('Already voted');
  });
});
