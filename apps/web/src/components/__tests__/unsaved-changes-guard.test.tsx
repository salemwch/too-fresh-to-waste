import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';

import { unsavedChanges } from '@/lib/unsaved-changes';
import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';

import { UnsavedChangesGuard } from '../unsaved-changes-guard';

const MESSAGES = { en, fr, ar } as const;

afterEach(() => unsavedChanges.cancel());

describe.each(Object.entries(MESSAGES))('UnsavedChangesGuard (%s)', (locale, messages) => {
  const copy = messages.common.unsavedChanges;
  const renderGuard = (ui: React.ReactNode) =>
    render(
      <NextIntlClientProvider locale={locale} messages={messages} timeZone='Africa/Tunis'>
        {ui}
      </NextIntlClientProvider>,
    );
  const leaveTo = (go: () => void) => act(() => unsavedChanges.leave(go, '/en/admin/users'));

  it('asks nothing until a navigation waits, then names what would be lost', async () => {
    const { unmount } = renderGuard(<UnsavedChangesGuard when what='the rules' />);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    leaveTo(jest.fn());
    // The dialog is a chunk of its own; the first one to open waits for it.
    expect(await screen.findByRole('dialog')).toHaveTextContent(
      copy.leaveTitle.replace('{what}', 'the rules'),
    );
    // The safe answer has focus, so Enter keeps the work.
    expect(screen.getByRole('button', { name: copy.stay })).toHaveFocus();
    unmount();
  });

  it('"Keep editing" drops the navigation; the page stays held', () => {
    const { unmount } = renderGuard(<UnsavedChangesGuard when what='the rules' />);
    const go = jest.fn();
    leaveTo(go);
    fireEvent.click(screen.getByRole('button', { name: copy.stay }));
    expect(go).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    const again = jest.fn();
    leaveTo(again);
    expect(again).not.toHaveBeenCalled();
    unmount();
  });

  it.each([
    ['Escape', () => fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })],
    [
      'the close button',
      () => fireEvent.click(screen.getByRole('button', { name: messages.common.close })),
    ],
  ])('%s answers "Keep editing": the navigation never runs', (_, how) => {
    const { unmount } = renderGuard(<UnsavedChangesGuard when what='the rules' />);
    const go = jest.fn();
    leaveTo(go);
    how();
    expect(go).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(unsavedChanges.getSnapshot().pending).toBe(false);
    unmount();
  });

  it('"Discard and leave" runs the navigation', () => {
    const { unmount } = renderGuard(<UnsavedChangesGuard when what='the rules' />);
    const go = jest.fn();
    leaveTo(go);
    fireEvent.click(screen.getByRole('button', { name: copy.leave }));
    expect(go).toHaveBeenCalledTimes(1);
    unmount();
  });

  it('holds nothing while the form is clean, and lets go when it unmounts', () => {
    const { rerender, unmount } = renderGuard(<UnsavedChangesGuard when={false} what='x' />);
    const clean = jest.fn();
    leaveTo(clean);
    expect(clean).toHaveBeenCalledTimes(1);

    rerender(
      <NextIntlClientProvider locale={locale} messages={messages} timeZone='Africa/Tunis'>
        <UnsavedChangesGuard when what='x' />
      </NextIntlClientProvider>,
    );
    const dirty = jest.fn();
    leaveTo(dirty);
    expect(dirty).not.toHaveBeenCalled();
    act(() => unsavedChanges.cancel());

    unmount();
    const after = jest.fn();
    leaveTo(after);
    expect(after).toHaveBeenCalledTimes(1);
  });

  it('a form saved while the question is open lets the navigation go ahead', () => {
    const { rerender, unmount } = renderGuard(<UnsavedChangesGuard when what='the rules' />);
    const go = jest.fn();
    leaveTo(go);
    rerender(
      <NextIntlClientProvider locale={locale} messages={messages} timeZone='Africa/Tunis'>
        <UnsavedChangesGuard when={false} what='the rules' />
      </NextIntlClientProvider>,
    );
    expect(go).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    unmount();
  });

  it('a form saved while the question is open closes the dialog, and focus goes back where it was', async () => {
    const page = (when: boolean) => (
      <NextIntlClientProvider locale={locale} messages={messages} timeZone='Africa/Tunis'>
        <button type='button'>Save</button>
        <UnsavedChangesGuard when={when} what='the rules' />
      </NextIntlClientProvider>
    );
    // The dialog's closing animation, as a browser reports it: Radix keeps a
    // closed dialog on the page until its animation ends. jsdom runs no CSS.
    const realStyle = window.getComputedStyle.bind(window);
    const styleSpy = jest.spyOn(window, 'getComputedStyle').mockImplementation((node, pseudo) => {
      const style = realStyle(node, pseudo);
      if (node.getAttribute('role') !== 'dialog') return style;
      // Live, as a browser's computed style is: Radix keeps the object.
      return new Proxy(style, {
        get: (target, key) => {
          if (key === 'animationName') {
            return node.getAttribute('data-state') === 'closed' ? 'exit' : 'enter';
          }
          const value: unknown = Reflect.get(target, key, target);
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });
    });
    const globals = globalThis as { CSS?: { escape?: (value: string) => string } | undefined };
    const realCss = globals.CSS;
    if (!realCss?.escape) globals.CSS = { ...realCss, escape: (value: string) => value };
    try {
      const { rerender, unmount } = render(page(true));
      const save = screen.getByRole('button', { name: 'Save' });
      save.focus();
      leaveTo(jest.fn());
      const dialog = await screen.findByRole('dialog');
      await waitFor(() => expect(screen.getByRole('button', { name: copy.stay })).toHaveFocus());

      rerender(page(false));
      // Closed, not torn out of the page: it plays its closing animation.
      expect(dialog).toBeInTheDocument();
      expect(dialog).toHaveAttribute('data-state', 'closed');
      // jsdom has neither AnimationEvent's `animationName` nor `CSS.escape`,
      // both of which Radix reads when the animation ends.
      const animationEnd = new Event('animationend', { bubbles: true });
      Object.defineProperty(animationEnd, 'animationName', { value: 'exit' });
      act(() => {
        dialog.dispatchEvent(animationEnd);
      });
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      await waitFor(() => expect(save).toHaveFocus());
      unmount();
    } finally {
      styleSpy.mockRestore();
      globals.CSS = realCss;
    }
  });

  it('"Keep editing" gives focus back to what had it: the dialog has no trigger for Radix to use', async () => {
    const { unmount } = renderGuard(
      <>
        <button type='button'>Save</button>
        <UnsavedChangesGuard when what='the rules' />
      </>,
    );
    const save = screen.getByRole('button', { name: 'Save' });
    save.focus();
    leaveTo(jest.fn());
    await screen.findByRole('dialog');
    fireEvent.click(screen.getByRole('button', { name: copy.stay }));
    await waitFor(() => expect(save).toHaveFocus());
    unmount();
  });

  it('a dirty form that leaves the page while the question is open takes the navigation with it', () => {
    const { unmount } = renderGuard(<UnsavedChangesGuard when what='the rules' />);
    const go = jest.fn();
    leaveTo(go);
    unmount();
    expect(go).not.toHaveBeenCalled();
    expect(unsavedChanges.getSnapshot()).toEqual({ top: null, pending: false });
  });

  it('two dirty forms on a page show one prompt, the latest one', () => {
    const { unmount } = renderGuard(
      <>
        <UnsavedChangesGuard when what='the rules' />
        <UnsavedChangesGuard when what='the wording' />
      </>,
    );
    leaveTo(jest.fn());
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    expect(screen.getByRole('dialog')).toHaveTextContent(
      copy.leaveTitle.replace('{what}', 'the wording'),
    );
    unmount();
  });
});
