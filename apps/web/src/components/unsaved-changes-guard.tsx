'use client';

import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import dynamic from 'next/dynamic';
import { useTranslations } from 'next-intl';

import { unsavedChanges } from '@/lib/unsaved-changes';

interface QuestionProps {
  open: boolean;
  /** What is lost, named in the question: "the notification rules". */
  what: string;
}

/**
 * The question when the dialog's chunk failed to load (a deploy replaced it,
 * the network dropped): the browser's own `confirm`, in the page's language.
 * A held navigation still gets an answer, and the page does not fall into its
 * error boundary over a prompt.
 */
function ConfirmQuestion({ open, what }: QuestionProps) {
  const t = useTranslations('common.unsavedChanges');
  const question = `${t('leaveTitle', { what })}\n\n${t('description')}`;
  useEffect(() => {
    // Checked again here: an effect run twice (React's StrictMode) must not
    // ask about a navigation already answered.
    if (!open || !unsavedChanges.getSnapshot().pending) return;
    if (window.confirm(question)) unsavedChanges.confirm();
    else unsavedChanges.cancel();
  }, [open, question]);
  return null;
}

// Requested the first time a form turns dirty, so it has arrived by the time a
// navigation asks; a navigation that comes sooner stays held until it renders.
const UnsavedChangesDialog = dynamic<QuestionProps>(
  () => import('./unsaved-changes-dialog').catch(() => ({ default: ConfirmQuestion })),
  { ssr: false },
);

/** Holds the page's guard while `dirty` (DESIGN.md §15.6); returns this holder's id. */
function useUnsavedChanges(dirty: boolean): string {
  const id = useId();
  // Declared before the hold, so on unmount its cleanup runs first (React runs
  // them in order) and the hold's cleanup knows the form left the page rather
  // than turned clean.
  const gone = useRef(false);
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
    };
  }, []);
  useEffect(() => {
    if (!dirty) return undefined;
    unsavedChanges.hold(id);
    return () => unsavedChanges.release(id, gone.current ? 'gone' : 'clean');
  }, [dirty, id]);
  return id;
}

interface UnsavedChangesGuardProps {
  /** The form would lose work if the page changed. */
  when: boolean;
  /** What is lost, named in the question: "the notification rules". */
  what: string;
}

/**
 * Holds the page while `when`, and asks "Leave without saving …?" when a link
 * or a router call would leave it. Only the latest form to hold shows the
 * prompt, so two dirty forms on a page never stack two dialogs.
 */
export function UnsavedChangesGuard({ when, what }: UnsavedChangesGuardProps) {
  const id = useUnsavedChanges(when);
  const state = useSyncExternalStore(
    unsavedChanges.subscribe,
    unsavedChanges.getSnapshot,
    unsavedChanges.getServerSnapshot,
  );
  const open = when && state.pending && state.top === id;

  // Mounted from the first time the form turns dirty, and kept: a form saved
  // while the question is open then closes the dialog the way Radix closes it
  // (focus goes back), rather than tearing it out of the page.
  const [armed, setArmed] = useState(when);
  if (when && !armed) setArmed(true);

  return armed ? <UnsavedChangesDialog open={open} what={what} /> : null;
}
