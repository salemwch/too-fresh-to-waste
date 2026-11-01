/**
 * Render probe for the Reassure perf tests (docs/decisions/0004).
 *
 * Reassure counts commits: one React.Profiler wraps the measured tree and every
 * commit under it is one render. A wasted render of a memoised child cannot
 * show up in that count on its own, because whatever re-renders the child (a
 * parent, a list cell) is itself inside the Profiler and commits either way.
 * Removing `memo` from OfferCard leaves the commit count unchanged.
 *
 * The probe makes it show. A probed component runs `useRenderProbe` on every
 * render; its effect wakes the <RenderProbeSink> mounted next to the measured
 * tree, and the sink's own state update is one more commit. So a commit in
 * which any probed component rendered costs exactly one extra commit, and a
 * commit in which none did costs nothing.
 *
 * Read the counts with that in mind: the sink's update is batched, so ten cards
 * rendering in the same commit add one, not ten. A scenario that must not
 * render a probed component (the same props again, a prop the cards do not
 * read) is the shape this detects; a scenario that legitimately renders some
 * cards cannot tell one wasted card from none.
 */

import { memo, useEffect, useLayoutEffect, useState } from 'react';

import type { ComponentType, ReactElement } from 'react';

let notifySink: (() => void) | null = null;

/** Runs on every render of a probed component. */
function useRenderProbe(): void {
  // No dependency array on purpose: it runs after every commit this component
  // rendered in, and only then.
  useEffect(() => {
    notifySink?.();
  });
}

/**
 * Mount once, inside the measured tree. Registered in a layout effect so it is
 * listening before the passive effects of the commit that mounted it run.
 */
export function RenderProbeSink(): null {
  const [, setTick] = useState(0);
  useLayoutEffect(() => {
    notifySink = () => setTick(tick => tick + 1);
    return () => {
      notifySink = null;
    };
  }, []);
  return null;
}

const MEMO_TYPE = Symbol.for('react.memo');

interface MemoLike<P> {
  $$typeof: symbol;
  type: (props: P) => ReactElement | null;
  compare: ((prev: P, next: P) => boolean) | null;
}

const isMemo = <P,>(component: unknown): component is MemoLike<P> =>
  typeof component === 'object' &&
  component !== null &&
  (component as { $$typeof?: unknown }).$$typeof === MEMO_TYPE;

/**
 * Wraps a function component so each of its renders is probed, and keeps it
 * exactly as memoised as the source made it: a `memo(...)` export is rebuilt
 * as `memo(probed, sameCompare)`, a plain function stays a plain function. That
 * is what lets a perf test see `memo` being removed from the source.
 */
export function probeComponent<P extends object>(component: ComponentType<P>): ComponentType<P> {
  const memoised = isMemo<P>(component);
  const render = (memoised ? component.type : component) as (props: P) => ReactElement | null;

  function Probed(props: P): ReactElement | null {
    useRenderProbe();
    return render(props);
  }
  Probed.displayName = `Probed(${(render as { displayName?: string }).displayName ?? render.name})`;

  return memoised ? (memo(Probed, component.compare ?? undefined) as ComponentType<P>) : Probed;
}
