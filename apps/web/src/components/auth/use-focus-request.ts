'use client';

import { useCallback, useEffect, useState } from 'react';

/**
 * Moves focus to an element by id once React has drawn it.
 *
 * After a failed submit the element to focus (the error message, the first
 * invalid field) often appears in the same update that reports the failure,
 * so it cannot be focused from the submit handler: it is not in the DOM yet.
 * This asks for it, and the effect focuses it after the commit. Each request
 * focuses again, even for the same id, so a second failed attempt still moves
 * focus back to the message (DESIGN.md §15.1).
 */
export function useFocusRequest(): (id: string) => void {
  const [request, setRequest] = useState<{ id: string; seq: number } | null>(null);

  useEffect(() => {
    if (request) document.getElementById(request.id)?.focus();
  }, [request]);

  return useCallback((id: string) => {
    setRequest(previous => ({ id, seq: (previous?.seq ?? 0) + 1 }));
  }, []);
}
