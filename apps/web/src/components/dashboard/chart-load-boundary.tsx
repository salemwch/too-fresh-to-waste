'use client';

import { Component, type ReactNode } from 'react';
import * as Sentry from '@sentry/nextjs';
import { Button } from '@foodwaste/ui';

interface ChartLoadBoundaryProps {
  children: ReactNode;
  /** Translated by the chart that owns the box (`dashboard.chartLoadFailed`). */
  message: string;
  /** Translated by the chart that owns the box (`common.retry`). */
  retryLabel: string;
}

interface ChartLoadBoundaryState {
  hasError: boolean;
}

/**
 * Keeps a failed chart plot inside its own card.
 *
 * The plots are `next/dynamic` chunks. When one fails to load (offline, or a
 * chunk that no longer exists after a deploy), the rejection is thrown during
 * render; without this boundary it reaches the route group's `error.tsx` and
 * the whole dashboard is replaced by an error page because of one chart.
 *
 * The fallback fills the parent's fixed-height box, so nothing around it
 * moves. Retry reloads the page: a stale chunk is only recovered by fetching
 * the new build, which is also what `providers/chunk-error-boundary.tsx` does.
 */
export class ChartLoadBoundary extends Component<ChartLoadBoundaryProps, ChartLoadBoundaryState> {
  override state: ChartLoadBoundaryState = { hasError: false };

  static getDerivedStateFromError(): ChartLoadBoundaryState {
    return { hasError: true };
  }

  override componentDidCatch(error: Error): void {
    Sentry.captureException(error);
  }

  private readonly handleRetry = (): void => {
    window.location.reload();
  };

  override render() {
    if (!this.state.hasError) return this.props.children;

    return (
      <div
        role='alert'
        className='flex h-full w-full flex-col items-center justify-center gap-sm text-center'
      >
        {/* The theme's muted text token: the admin card follows dark mode. */}
        <p className='text-sm text-muted-foreground'>{this.props.message}</p>
        <Button type='button' variant='outline' size='sm' onClick={this.handleRetry}>
          {this.props.retryLabel}
        </Button>
      </div>
    );
  }
}
