'use client';

import { useCallback } from 'react';

import { usePublicHeroes } from '@/hooks/use-public';

import { HeroesHero } from './HeroesHero';
import { HeroesWall } from './HeroesWall';
import { JoinTheWall } from './JoinTheWall';

const JOIN_ID = 'join-the-wall';

/**
 * The Heroes Wall page body: the teal opening with the community totals, the
 * wall itself, and how to get on it.
 */
export default function HeroesWallClient() {
  const { data, status, refetch } = usePublicHeroes();
  // A refetch that fails after a success keeps its data (TanStack Query v5):
  // keep showing the wall rather than swapping it for an error.
  const wallStatus = data ? 'success' : status;
  const onRetry = useCallback(() => {
    void refetch();
  }, [refetch]);

  return (
    <main role='main'>
      <HeroesHero />
      <HeroesWall data={data} status={wallStatus} onRetry={onRetry} joinId={JOIN_ID} />
      <JoinTheWall id={JOIN_ID} />
    </main>
  );
}
