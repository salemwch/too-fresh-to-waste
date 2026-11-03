'use client';

import { useCallback, useEffect, useRef, useState, type FocusEvent } from 'react';

/**
 * One disclosure (WAI-ARIA APG): a button that shows and hides a region.
 * Shared by the site header's menus and the language switcher, so they open,
 * close and hand focus back the same way:
 *
 * - **Esc closes the innermost open one only.** Every open disclosure is a
 *   layer on one stack, and a single document listener closes the top layer.
 *   The language list inside an open mobile menu closes first; the next Esc
 *   closes the menu. An element-level handler cannot do this for the mobile
 *   menu, whose Esc has to work wherever focus has wandered. Focus goes back
 *   to the button when it was inside (or nowhere), never stolen from elsewhere.
 * - **A pointer down outside closes it** (`closeOnOutsidePointer`), without
 *   moving focus: the pointer already chose where it goes.
 * - **Focus leaving closes it**: spread `onBlur` on the element that holds
 *   the button and the region.
 * - `returnFocus: 'always'` sends focus back to the button however it closed,
 *   which is what a dialog-like menu needs (DESIGN.md §13.5).
 *
 * Controlled (`open` + `onOpenChange`) when the owner must decide more, such
 * as "one header panel at a time"; otherwise it keeps its own state.
 */
export interface DisclosureOptions {
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** A pointer down outside the trigger and the container closes it. Default true. */
  closeOnOutsidePointer?: boolean;
  /** `'escape'` (default): only Esc hands focus back to the trigger. */
  returnFocus?: 'escape' | 'always';
}

interface Layer {
  escape: () => void;
}

/** Open disclosures, innermost (most recently opened) last. */
const layers: Layer[] = [];

function onDocumentKeyDown(event: KeyboardEvent): void {
  // A Radix dialog above (the unsaved-changes prompt) handles its own Esc in
  // the capture phase and marks it handled.
  if (event.key !== 'Escape' || event.defaultPrevented) return;
  const top = layers.at(-1);
  if (!top) return;
  event.preventDefault();
  top.escape();
}

function pushLayer(layer: Layer): void {
  layers.push(layer);
  if (layers.length === 1) document.addEventListener('keydown', onDocumentKeyDown);
}

function removeLayer(layer: Layer): void {
  const index = layers.indexOf(layer);
  if (index !== -1) layers.splice(index, 1);
  if (layers.length === 0) document.removeEventListener('keydown', onDocumentKeyDown);
}

export function useDisclosure<
  TTrigger extends HTMLElement = HTMLButtonElement,
  TContainer extends HTMLElement = HTMLDivElement,
>(options: DisclosureOptions = {}) {
  const {
    open: controlledOpen,
    onOpenChange,
    closeOnOutsidePointer = true,
    returnFocus = 'escape',
  } = options;
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const isControlled = controlledOpen !== undefined;
  const isOpen = isControlled ? controlledOpen : uncontrolledOpen;

  const triggerRef = useRef<TTrigger>(null);
  const containerRef = useRef<TContainer>(null);

  const setOpen = useCallback(
    (next: boolean) => {
      if (!isControlled) setUncontrolledOpen(next);
      onOpenChange?.(next);
    },
    [isControlled, onOpenChange],
  );

  /*
   * The listeners below are registered once per open period and call the
   * latest `setOpen` through this ref. Re-registering them on every render
   * (an owner passing an inline `onOpenChange`) would move an outer layer
   * back on top of an inner one and break "innermost first".
   */
  const setOpenRef = useRef(setOpen);
  useEffect(() => {
    setOpenRef.current = setOpen;
  }, [setOpen]);

  useEffect(() => {
    if (!isOpen) return undefined;
    const layer: Layer = {
      escape: () => {
        const active = document.activeElement;
        const focusWasHere =
          active === null ||
          active === document.body ||
          (containerRef.current?.contains(active) ?? false) ||
          (triggerRef.current?.contains(active) ?? false);
        setOpenRef.current(false);
        if (focusWasHere) triggerRef.current?.focus();
      },
    };
    pushLayer(layer);
    return () => removeLayer(layer);
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen || !closeOnOutsidePointer) return undefined;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target instanceof Node ? event.target : null;
      if (target && containerRef.current?.contains(target)) return;
      if (target && triggerRef.current?.contains(target)) return;
      setOpenRef.current(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [isOpen, closeOnOutsidePointer]);

  const wasOpen = useRef(false);
  useEffect(() => {
    if (isOpen) {
      wasOpen.current = true;
      return;
    }
    if (wasOpen.current && returnFocus === 'always') triggerRef.current?.focus();
    wasOpen.current = false;
  }, [isOpen, returnFocus]);

  const open = useCallback(() => setOpen(true), [setOpen]);
  const close = useCallback(() => setOpen(false), [setOpen]);
  const toggle = useCallback(() => setOpen(!isOpen), [setOpen, isOpen]);

  /** Closes it when focus moves out of the element this is spread on. */
  const onBlur = useCallback(
    (event: FocusEvent<HTMLElement>) => {
      if (!isOpen) return;
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOpen(false);
    },
    [isOpen, setOpen],
  );

  return { isOpen, open, close, toggle, triggerRef, containerRef, onBlur };
}
