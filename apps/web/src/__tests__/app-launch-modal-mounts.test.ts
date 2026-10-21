/**
 * The App Store buttons open the launch popup ("coming soon on the App Store").
 * The popup is not global: each route-group layout that renders the Footer
 * (whose App Store button opens it) must mount it and send its messages, or the
 * button does nothing. The (legal) pages shipped without it until 2026-10-21.
 *
 * A registration chain (.claude/rules/registration-chains.md): the two halves
 * live in different files and nothing else compares them.
 */
import fs from 'fs';
import path from 'path';

const APP = path.join(__dirname, '..', 'app', '[locale]');

const layouts = fs
  .readdirSync(APP, { withFileTypes: true })
  .filter(d => d.isDirectory())
  .map(d => path.join(APP, d.name, 'layout.tsx'))
  .filter(file => fs.existsSync(file))
  .map(file => [path.relative(APP, file), fs.readFileSync(file, 'utf8')] as const)
  .filter(([, source]) => /<Footer\b/.test(source));

it('finds the layouts that render the footer', () => {
  // (marketing) and (legal) today; a new one joins this list automatically.
  expect(layouts.map(([file]) => file.split(path.sep)[0]).sort()).toEqual(
    expect.arrayContaining(['(legal)', '(marketing)']),
  );
});

it.each(layouts)('%s mounts the launch popup with its messages', (_file, source) => {
  expect(source).toMatch(/<AppLaunchModal\s*\/>/);
  // Either its own namespace list or the marketing layout's shared one.
  expect(source).toMatch(/'appLaunchModal'|MARKETING_LAYOUT_NAMESPACES/);
});
