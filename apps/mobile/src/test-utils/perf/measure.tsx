/**
 * Shared harness for the Reassure perf tests (`*.perf-test.tsx`, run by
 * `pnpm --filter @foodwaste/mobile test:perf`). See docs/decisions/0004.
 */

import { act } from '@testing-library/react-native';
import { useLayoutEffect, useState } from 'react';
import { configure, measureRenders, type MeasureRendersOptions } from 'reassure';

import { ThemeProvider } from '@/design-system/providers';

import { RenderProbeSink } from './renderProbe';

import type { ComponentType, ReactElement } from 'react';

// Both testing libraries are installed (web's @testing-library/react is
// hoisted to the root), so name the one these tests render with instead of
// letting Reassure guess. Here and not in a Jest setupFiles entry: Reassure
// requires the library when it loads, and before the test framework is set up
// that require fails and it reports the library as missing.
configure({ testingLibrary: 'react-native' });

/**
 * Longer than FlatList's cell-update batch: after a re-render, VirtualizedList
 * schedules its next cell window with `setTimeout(…, updateCellsBatchingPeriod
 * ?? 50)`, and that update is one more commit. A scenario that ended before the
 * 50 ms counted it on a slow run and missed it on a fast one, so
 * "keeps its cards when a background refetch fails" measured 4 or 5 renders in
 * the same run (2026-11-03). Waiting past it inside `act` makes the count the
 * same on every machine: timers fire in due order, and the list's was set first.
 */
const LIST_SETTLE_MS = 100;

/** Outside the Profiler: the theme's own render is not part of the count. */
function PerfProviders({ children }: { children: ReactElement }): ReactElement {
  return <ThemeProvider>{children}</ThemeProvider>;
}

/**
 * `measureRenders` with the probe sink mounted beside `ui` and the app's
 * providers around it. Each test gets its own entry in the Reassure report,
 * named after the test.
 */
export async function measureProbedRenders(
  ui: ReactElement,
  options: Omit<MeasureRendersOptions, 'wrapper'> = {},
): Promise<void> {
  await measureRenders(
    <>
      <RenderProbeSink />
      {ui}
    </>,
    { ...options, wrapper: PerfProviders },
  );
}

/**
 * A parent that renders `Component` and can be told to re-render it.
 * `rerenderParent()` re-renders with equal props (a new element, the same
 * values), which is what a memoised child must skip; `rerenderParent(changes)`
 * re-renders with those props replaced.
 *
 * The parent is not probed, so a re-render that reaches no probed component
 * costs one commit; one that does costs two.
 */
export function createRerenderHarness<P extends object>(
  Component: ComponentType<P>,
  props: P,
): { ui: ReactElement; rerenderParent: (changes?: Partial<P>) => Promise<void> } {
  let update: ((changes: Partial<P>) => void) | null = null;

  function Parent(): ReactElement {
    // Each mount (Reassure mounts once per run) starts from the given props.
    const [current, setCurrent] = useState(props);
    useLayoutEffect(() => {
      update = changes => setCurrent(previous => ({ ...previous, ...changes }));
      return () => {
        update = null;
      };
    }, []);
    return <Component {...current} />;
  }

  return {
    ui: <Parent />,
    rerenderParent: async (changes = {}) => {
      if (update === null) throw new Error('rerenderParent called before the harness mounted');
      const apply = update;
      await act(async () => {
        apply(changes);
      });
      // Let a list's batched cell update land inside the measurement.
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, LIST_SETTLE_MS));
      });
    },
  };
}
