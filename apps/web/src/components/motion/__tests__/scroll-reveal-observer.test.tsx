import { act, render } from '@testing-library/react';

import {
  REVEAL_THRESHOLD,
  ScrollRevealObserver,
  TALL_ROOT_MARGIN,
} from '@/components/motion/ScrollRevealObserver';

/**
 * jsdom has no IntersectionObserver, so a fake records what is observed and
 * lets each test say which elements reached the screen.
 */
class FakeIntersectionObserver {
  static instances: FakeIntersectionObserver[] = [];
  readonly observed = new Set<Element>();
  readonly options: IntersectionObserverInit | undefined;
  disconnected = false;

  constructor(
    private readonly callback: IntersectionObserverCallback,
    options?: IntersectionObserverInit,
  ) {
    this.options = options;
    FakeIntersectionObserver.instances.push(this);
  }

  observe(el: Element) {
    this.observed.add(el);
  }

  unobserve(el: Element) {
    this.observed.delete(el);
  }

  disconnect() {
    this.disconnected = true;
    this.observed.clear();
  }

  /** Fire one entry per element, as the browser does when they cross. */
  cross(elements: Element[], isIntersecting = true) {
    const entries = elements.map(
      target => ({ target, isIntersecting }) as IntersectionObserverEntry,
    );
    act(() => this.callback(entries, this as unknown as IntersectionObserver));
  }
}

/** The 12%-of-the-element trigger. */
const observer = () => {
  const instance = FakeIntersectionObserver.instances[0];
  if (!instance) throw new Error('no IntersectionObserver was created');
  return instance;
};

/** The tall-element trigger. */
const tallObserver = () => {
  const instance = FakeIntersectionObserver.instances[1];
  if (!instance) throw new Error('no tall-element IntersectionObserver was created');
  return instance;
};

const byId = (id: string) => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`#${id} is not in the document`);
  return el;
};

function Page() {
  return (
    <>
      <ScrollRevealObserver />
      <h2 id='heading' className='sr-up'>
        Heading
      </h2>
      <p id='card' className='sr-left sr-d2'>
        Card
      </p>
      <p id='plain'>Not revealed by scroll</p>
    </>
  );
}

const original = (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver;

beforeEach(() => {
  FakeIntersectionObserver.instances = [];
  (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver =
    FakeIntersectionObserver;
});

afterEach(() => {
  (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = original;
});

describe('ScrollRevealObserver (DESIGN.md §8.4)', () => {
  it('watches every scroll entrance with the /parcless-bag threshold, and nothing else', () => {
    render(<Page />);

    expect(observer().options).toEqual({ threshold: REVEAL_THRESHOLD });
    expect(REVEAL_THRESHOLD).toBe(0.12);
    expect([...observer().observed].map(el => el.id).sort()).toEqual(['card', 'heading']);
  });

  it('also watches by position, so an element too tall to be 12% visible still enters', () => {
    render(<Page />);

    expect(tallObserver().options).toEqual({ rootMargin: TALL_ROOT_MARGIN, threshold: 0 });
    expect(TALL_ROOT_MARGIN).toBe('0px 0px -12% 0px');
    expect([...tallObserver().observed].map(el => el.id).sort()).toEqual(['card', 'heading']);

    tallObserver().cross([byId('card')]);

    expect(byId('card')).toHaveAttribute('data-revealed', 'true');
    // Revealed once: neither trigger watches it any more.
    expect(observer().observed.has(byId('card'))).toBe(false);
    expect(tallObserver().observed.has(byId('card'))).toBe(false);
  });

  it('reveals each element when it reaches the screen, not when its neighbour does', () => {
    render(<Page />);

    observer().cross([byId('heading')]);

    expect(byId('heading')).toHaveAttribute('data-revealed', 'true');
    expect(byId('card')).not.toHaveAttribute('data-revealed');
  });

  it('leaves an element hidden while it is only leaving or not yet in view', () => {
    render(<Page />);

    observer().cross([byId('card')], false);

    expect(byId('card')).not.toHaveAttribute('data-revealed');
    expect(observer().observed.has(byId('card'))).toBe(true);
  });

  it('reveals once: a revealed element stops being watched', () => {
    render(<Page />);

    observer().cross([byId('card')]);

    expect(byId('card')).toHaveAttribute('data-revealed', 'true');
    expect(observer().observed.has(byId('card'))).toBe(false);
  });

  it('picks up an entrance rendered after mount, and one nested inside a new node', async () => {
    render(<Page />);

    const late = document.createElement('div');
    late.className = 'sr-scale';
    late.id = 'late';
    const wrapper = document.createElement('section');
    wrapper.innerHTML = '<p id="nested" class="sr-right">Nested</p>';

    await act(async () => {
      document.body.append(late, wrapper);
      // MutationObserver callbacks run as a microtask.
      await Promise.resolve();
    });

    expect(observer().observed.has(late)).toBe(true);
    expect(observer().observed.has(byId('nested'))).toBe(true);

    observer().cross([late]);
    expect(late).toHaveAttribute('data-revealed', 'true');
    late.remove();
    wrapper.remove();
  });

  it('does not watch an element that arrives already revealed', async () => {
    render(<Page />);

    const done = document.createElement('p');
    done.className = 'sr-up';
    done.dataset.revealed = 'true';

    await act(async () => {
      document.body.append(done);
      await Promise.resolve();
    });

    expect(observer().observed.has(done)).toBe(false);
    done.remove();
  });

  it('shows everything at once when the browser has no IntersectionObserver', () => {
    delete (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver;

    render(<Page />);

    expect(byId('heading')).toHaveAttribute('data-revealed', 'true');
    expect(byId('card')).toHaveAttribute('data-revealed', 'true');
    expect(byId('plain')).not.toHaveAttribute('data-revealed');
  });

  it('stops watching when the layout unmounts', () => {
    const { unmount } = render(<Page />);
    const instance = observer();

    unmount();

    expect(instance.disconnected).toBe(true);
  });
});
