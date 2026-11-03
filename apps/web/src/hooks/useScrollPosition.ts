import { useState, useEffect } from 'react';
import { usePathname } from 'next/navigation';

interface ScrollPosition {
  scrollY: number;
  isScrolled: boolean;
}

/**
 * Custom hook to track scroll position and determine if user has scrolled past threshold
 * Route-aware: the position is read again after every navigation.
 *
 * @param threshold - Pixel value to determine when isScrolled becomes true (default: 50)
 * @returns Object with scrollY position and isScrolled boolean
 */
export function useScrollPosition(threshold: number = 50): ScrollPosition {
  const pathname = usePathname();

  // Initialize with actual scroll position (SSR-safe)
  const [scrollPosition, setScrollPosition] = useState<ScrollPosition>(() => {
    // Server-side: default to top
    if (typeof window === 'undefined') {
      return { scrollY: 0, isScrolled: false };
    }
    // Client-side: use actual scroll position immediately
    const currentScrollY = window.scrollY;
    return {
      scrollY: currentScrollY,
      isScrolled: currentScrollY > threshold,
    };
  });

  /*
   * Re-read the real position after every route change. It used to be reset
   * to "top of the page" on a pathname change, which was only true while the
   * header also scrolled every navigation to the top. It no longer does, so
   * Back can land at a scrolled position - often the same `scrollY`, which
   * fires no scroll event to correct it - and the header showed its
   * top-of-page colour over the middle of the page. The effect runs after
   * Next.js has applied its own scroll for the navigation (a forward one goes
   * to the top), so the value it reads is the one on screen.
   */
  useEffect(() => {
    // Only run on client side
    if (typeof window === 'undefined') return;

    const handleScroll = () => {
      const currentScrollY = window.scrollY;
      setScrollPosition({
        scrollY: currentScrollY,
        isScrolled: currentScrollY > threshold,
      });
    };

    // The position now: on mount, and after each navigation (see above).
    handleScroll();

    // Add scroll listener with passive flag for better performance
    window.addEventListener('scroll', handleScroll, { passive: true });

    // Cleanup
    return () => window.removeEventListener('scroll', handleScroll);
  }, [threshold, pathname]);

  return scrollPosition;
}
