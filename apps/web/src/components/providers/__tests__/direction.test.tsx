/**
 * Arabic layouts depend on Radix reading the page direction from
 * `DirectionProvider` (AppProviders, DESIGN.md 19-E22).
 *
 * That only works while every Radix primitive shares ONE copy of
 * `@radix-ui/react-direction`: each copy is its own React context. A
 * dependency bump once gave react-tabs its own 1.1.5 and react-dropdown-menu
 * its own 1.1.4 next to the app's 1.1.2, and from then on Tabs and dropdown
 * menus laid out left-to-right in Arabic while Select (still on 1.1.2) was
 * fine. Nothing failed except one RTL screenshot. The root `pnpm.overrides`
 * entry now holds a single version; these tests are what notice if it slips.
 */
import { existsSync, readdirSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';

import { DirectionProvider } from '@radix-ui/react-direction';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';

const renderTabs = (dir: 'ltr' | 'rtl') =>
  render(
    <DirectionProvider dir={dir}>
      <Tabs defaultValue='today'>
        <TabsList>
          <TabsTrigger value='today'>Today</TabsTrigger>
          <TabsTrigger value='upcoming'>Upcoming</TabsTrigger>
          <TabsTrigger value='past'>Past</TabsTrigger>
        </TabsList>
      </Tabs>
    </DirectionProvider>,
  );

describe('Tabs follow the page direction', () => {
  it.each(['ltr', 'rtl'] as const)('the tabs root takes dir="%s" from the provider', dir => {
    renderTabs(dir);

    // Radix puts `dir` on the Tabs root, which the list lays out inside.
    expect(screen.getByRole('tablist').closest('[dir]')).toHaveAttribute('dir', dir);
  });

  it('moves to the next tab with ArrowLeft in Arabic, the way an RTL reader expects', async () => {
    renderTabs('rtl');
    const today = screen.getByRole('tab', { name: 'Today' });
    today.focus();

    fireEvent.keyDown(today, { key: 'ArrowLeft' });

    // Radix moves roving focus on a deferred tick.
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Upcoming' })).toHaveFocus());
  });

  it('moves to the next tab with ArrowRight in English', async () => {
    renderTabs('ltr');
    const today = screen.getByRole('tab', { name: 'Today' });
    today.focus();

    fireEvent.keyDown(today, { key: 'ArrowRight' });

    // Radix moves roving focus on a deferred tick.
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Upcoming' })).toHaveFocus());
  });
});

describe('one copy of @radix-ui/react-direction', () => {
  /** A package's own folder, found from its entry point (exports hide package.json). */
  const packageRoot = (name: string): string => {
    let dir = dirname(require.resolve(name));
    while (!dir.replace(/\\/g, '/').endsWith(name)) dir = dirname(dir);
    return dir;
  };

  const directionFrom = (name: string): string =>
    require.resolve('@radix-ui/react-direction', { paths: [packageRoot(name)] });

  // Every Radix package that reads direction from context, including the
  // transitive ones: the stray copies lived inside react-menu (under
  // dropdown-menu) and react-roving-focus (under tabs).
  it.each([
    '@radix-ui/react-tabs',
    '@radix-ui/react-roving-focus',
    '@radix-ui/react-dropdown-menu',
    '@radix-ui/react-menu',
    '@radix-ui/react-select',
  ])('%s resolves the same direction module as the app provider', name => {
    const appCopy = require.resolve('@radix-ui/react-direction');

    expect(join(directionFrom(name))).toBe(join(appCopy));
  });

  it('is installed exactly once, at any depth', () => {
    // The check above resolves each package from where the app sees it, so a
    // copy nested under a nested package (react-tabs' own react-roving-focus,
    // say) is invisible to it. This walks every node_modules the app can
    // load from instead. Symlinked workspace packages are skipped, which also
    // keeps the walk from looping.
    const appCopy = require.resolve('@radix-ui/react-direction');
    const repoRoot = appCopy.slice(0, appCopy.indexOf(`${sep}node_modules${sep}`));
    const copies: string[] = [];

    const packagesIn = (nodeModules: string): string[] =>
      readdirSync(nodeModules, { withFileTypes: true })
        .filter(entry => entry.isDirectory() && !entry.name.startsWith('.'))
        .flatMap(entry =>
          entry.name.startsWith('@')
            ? readdirSync(join(nodeModules, entry.name), { withFileTypes: true })
                .filter(scoped => scoped.isDirectory())
                .map(scoped => join(nodeModules, entry.name, scoped.name))
            : [join(nodeModules, entry.name)],
        );

    const visit = (nodeModules: string): void => {
      if (!existsSync(nodeModules)) return;
      const direction = join(nodeModules, '@radix-ui', 'react-direction');
      if (existsSync(join(direction, 'package.json'))) copies.push(direction);
      for (const pkg of packagesIn(nodeModules)) visit(join(pkg, 'node_modules'));
    };

    visit(join(repoRoot, 'node_modules'));
    visit(join(repoRoot, 'apps', 'web', 'node_modules'));
    // @foodwaste/ui is reached through a symlink the walk skips, and it has
    // Radix dependencies of its own (react-dropdown-menu), so walk it directly.
    visit(join(repoRoot, 'packages', 'ui', 'node_modules'));

    expect(copies).toEqual([join(repoRoot, 'node_modules', '@radix-ui', 'react-direction')]);
  });
});
