'use client';

import { useEffect } from 'react';

/** Every element that enters on scroll (globals.css, DESIGN.md §8.4). */
const REVEAL_SELECTOR = '.sr-left, .sr-right, .sr-up, .sr-scale';

/** 12% of the element in view: the /parcless-bag timing the owner picked. */
export const REVEAL_THRESHOLD = 0.12;

/** The tall-element fallback: the bottom 12% of the screen does not count. */
export const TALL_ROOT_MARGIN = '0px 0px -12% 0px';

/**
 * Reveals each `.sr-*` element on its own, the first time 12% of it is on
 * screen, by setting `data-revealed="true"` on it. Mounted once in the
 * marketing layout, so a page opts in with a class and nothing else, server
 * component or not.
 *
 * Elements rendered later (a client list that loads, the next page after a
 * client-side navigation) are picked up by a MutationObserver. Each element is
 * revealed once and then forgotten; the reveal never replays.
 *
 * Reduced motion is handled in CSS (a fade with no movement), so this runs
 * either way. Without IntersectionObserver everything is shown at once rather
 * than left blank.
 */
export function ScrollRevealObserver() {
  useEffect(() => {
    const reveal = (el: Element) => {
      if (el instanceof HTMLElement) el.dataset.revealed = 'true';
    };

    const pending = (root: ParentNode): Element[] => {
      const found = Array.from(root.querySelectorAll(REVEAL_SELECTOR));
      if (root instanceof Element && root.matches(REVEAL_SELECTOR)) found.unshift(root);
      return found.filter(el => el.getAttribute('data-revealed') !== 'true');
    };

    if (typeof IntersectionObserver === 'undefined') {
      pending(document).forEach(reveal);
      return;
    }

    const onEntries: IntersectionObserverCallback = entries => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        reveal(entry.target);
        observers.forEach(observer => observer.unobserve(entry.target));
      }
    };
    const observers = [
      // The /parcless-bag trigger: 12% of the element on screen.
      new IntersectionObserver(onEntries, { threshold: REVEAL_THRESHOLD }),
      // An element taller than about eight screens can never be 12% visible.
      // This one fires once its top is 12% of the screen up from the bottom,
      // whatever its height, so nothing can stay hidden.
      new IntersectionObserver(onEntries, { rootMargin: TALL_ROOT_MARGIN, threshold: 0 }),
    ];
    const watch = (el: Element) => observers.forEach(observer => observer.observe(el));

    pending(document).forEach(watch);

    const mutations = new MutationObserver(records => {
      for (const record of records) {
        record.addedNodes.forEach(node => {
          if (node instanceof Element) pending(node).forEach(watch);
        });
      }
    });
    mutations.observe(document.body, { childList: true, subtree: true });

    return () => {
      mutations.disconnect();
      observers.forEach(observer => observer.disconnect());
    };
  }, []);

  return null;
}
