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
    },
  };
}
