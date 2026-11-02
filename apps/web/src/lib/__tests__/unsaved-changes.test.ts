import { unsavedChanges } from '../unsaved-changes';

/**
 * What the unsaved-changes guard holds and what it lets through
 * (DESIGN.md §15.6). The store is module state, so every test releases what
 * it held.
 */

const held: string[] = [];
const hold = (id: string) => {
  held.push(id);
  unsavedChanges.hold(id);
};

beforeEach(() => {
  window.history.pushState({}, '', '/en/admin/notifications');
});

afterEach(() => {
  unsavedChanges.cancel();
  held.splice(0).forEach(id => unsavedChanges.release(id));
  document.body.innerHTML = '';
});

describe('a navigation through the guard', () => {
  it('runs at once when no form holds the page', () => {
    const go = jest.fn();
    unsavedChanges.leave(go, '/en/admin/users');
    expect(go).toHaveBeenCalledTimes(1);
    expect(unsavedChanges.getSnapshot().pending).toBe(false);
  });

  it('waits while a form holds the page, and runs once on "Discard and leave"', () => {
    hold('rules');
    const go = jest.fn();
    unsavedChanges.leave(go, '/en/admin/users');
    expect(go).not.toHaveBeenCalled();
    expect(unsavedChanges.getSnapshot()).toEqual({ top: 'rules', pending: true });

    unsavedChanges.confirm();
    expect(go).toHaveBeenCalledTimes(1);
    expect(unsavedChanges.getSnapshot().pending).toBe(false);
    unsavedChanges.confirm();
    expect(go).toHaveBeenCalledTimes(1);
  });

  it('is dropped on "Keep editing" and never runs', () => {
    hold('rules');
    const go = jest.fn();
    unsavedChanges.leave(go, '/en/admin/users');
    unsavedChanges.cancel();
    unsavedChanges.confirm();
    expect(go).not.toHaveBeenCalled();
    expect(unsavedChanges.getSnapshot().pending).toBe(false);
  });

  it.each([
    ['the same page (another query or tab)', '/en/admin/notifications', true],
    ['another page', '/en/admin/users', false],
    ['the same page in another language', '/fr/admin/notifications', false],
    ['an unknown target (back, forward, the language switcher)', undefined, false],
    ['a target that could not be resolved', null, false],
  ])('to %s runs at once: %p', (_, target, runsAtOnce) => {
    hold('rules');
    const go = jest.fn();
    unsavedChanges.leave(go, target);
    expect(go).toHaveBeenCalledTimes(runsAtOnce ? 1 : 0);
  });

  it('lets a navigation started inside a confirmed one through (the language switcher writes its cookie, then replaces)', () => {
    hold('rules');
    const inner = jest.fn();
    unsavedChanges.leave(() => unsavedChanges.leave(inner, '/fr/admin/notifications'));
    unsavedChanges.confirm();
    expect(inner).toHaveBeenCalledTimes(1);
  });

  it('once the user chose to leave, nothing asks again until the forms are gone; then a new form holds again', () => {
    hold('rules');
    unsavedChanges.leave(jest.fn(), '/en/admin/users');
    unsavedChanges.confirm();

    // The navigation is under way (a sign-out ends in a full page load): no second question.
    const unload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(false);
    const meanwhile = jest.fn();
    unsavedChanges.leave(meanwhile, '/en/admin/users');
    expect(meanwhile).toHaveBeenCalledTimes(1);

    // The page went: its forms let go. The next dirty form is held as usual.
    held.splice(0).forEach(id => unsavedChanges.release(id));
    hold('next-page');
    const later = jest.fn();
    unsavedChanges.leave(later, '/en/admin/users');
    expect(later).not.toHaveBeenCalled();
  });

  it('a confirmed Back that stays on this page (another tab of it) leaves the dirty form held again', () => {
    hold('rules');
    unsavedChanges.leave(jest.fn());
    unsavedChanges.confirm();
    window.dispatchEvent(new PopStateEvent('popstate'));

    const unload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(true);
    const next = jest.fn();
    unsavedChanges.leave(next, '/en/admin/users');
    expect(next).not.toHaveBeenCalled();
  });

  it('when the last form lets go, a waiting navigation is dropped, never run without an answer', () => {
    hold('rules');
    const go = jest.fn();
    unsavedChanges.leave(go, '/en/admin/users');
    held.splice(0).forEach(id => unsavedChanges.release(id));
    expect(unsavedChanges.getSnapshot()).toEqual({ top: null, pending: false });
    unsavedChanges.confirm();
    expect(go).not.toHaveBeenCalled();
  });

  it('shows the prompt on the latest form to hold, then on the one before it', () => {
    hold('rules');
    hold('wording');
    expect(unsavedChanges.getSnapshot().top).toBe('wording');
    unsavedChanges.release('wording');
    expect(unsavedChanges.getSnapshot().top).toBe('rules');
  });

  it('holding the same form twice needs one release', () => {
    hold('rules');
    unsavedChanges.hold('rules');
    unsavedChanges.release('rules');
    expect(unsavedChanges.getSnapshot().top).toBeNull();
  });
});

describe('reload, closed tab, leaving the site', () => {
  const unload = () => {
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    return event;
  };

  it('asks the browser only while a form holds the page', () => {
    expect(unload().defaultPrevented).toBe(false);
    hold('rules');
    expect(unload().defaultPrevented).toBe(true);
    held.splice(0).forEach(id => unsavedChanges.release(id));
    expect(unload().defaultPrevented).toBe(false);
  });
});

describe('a link click', () => {
  /** A link whose own click handler stands for Next.js's Link: it sees the click only if the guard let it through. */
  const link = (href: string, attributes: Record<string, string> = {}) => {
    const anchor = document.createElement('a');
    anchor.href = href;
    anchor.textContent = 'go';
    Object.entries(attributes).forEach(([name, value]) => anchor.setAttribute(name, value));
    const reached = jest.fn((event: MouseEvent) => event.preventDefault());
    anchor.addEventListener('click', reached);
    document.body.append(anchor);
    return { anchor, reached };
  };
  const click = (anchor: HTMLElement, init: MouseEventInit = {}) =>
    anchor.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...init }));

  it('to another page is stopped before the router sees it, and clicked again on "Discard and leave"', () => {
    hold('rules');
    const { anchor, reached } = link('/en/admin/users');
    click(anchor);
    expect(reached).not.toHaveBeenCalled();
    expect(unsavedChanges.getSnapshot().pending).toBe(true);

    unsavedChanges.confirm();
    expect(reached).toHaveBeenCalledTimes(1);
  });

  it('reaches the link on a child element of it too', () => {
    hold('rules');
    const { anchor, reached } = link('/en/admin/users');
    const icon = document.createElement('span');
    anchor.append(icon);
    click(icon);
    expect(reached).not.toHaveBeenCalled();
  });

  it('goes through when nothing holds the page', () => {
    const { anchor, reached } = link('/en/admin/users');
    click(anchor);
    expect(reached).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['the same page with another tab', '/en/admin/notifications?tab=performance', {}, {}],
    ['a new tab (Ctrl)', '/en/admin/users', {}, { ctrlKey: true }],
    ['a new tab (Cmd)', '/en/admin/users', {}, { metaKey: true }],
    ['a new window (Shift)', '/en/admin/users', {}, { shiftKey: true }],
    ['a middle click', '/en/admin/users', {}, { button: 1 }],
    ['target _blank', '/en/admin/users', { target: '_blank' }, {}],
    ['a download', '/en/admin/export.csv', { download: '' }, {}],
    ['another site (the browser asks itself)', 'https://example.org/', {}, {}],
  ])('to %s goes through even while held', (_, href, attributes, init) => {
    hold('rules');
    const { anchor, reached } = link(href, attributes);
    click(anchor, init);
    expect(reached).toHaveBeenCalledTimes(1);
    expect(unsavedChanges.getSnapshot().pending).toBe(false);
  });

  it('stops nothing once the last form lets go', () => {
    hold('rules');
    held.splice(0).forEach(id => unsavedChanges.release(id));
    const { anchor, reached } = link('/en/admin/users');
    click(anchor);
    expect(reached).toHaveBeenCalledTimes(1);
  });
});
