import { test, expect, settle, localePath } from './fixtures';

/**
 * Shared primitives, screenshotted section by section rather than as one long
 * page.
 *
 * Per-section shots keep a diff readable: when Button changes, the Button
 * baseline fails and nothing else does. A single full-page baseline would go
 * red for any change anywhere and tell you nothing about where.
 */

const SECTIONS = [
  'button',
  'form',
  'card',
  'badge',
  'alert',
  'separator',
  'select',
  'tabs',
] as const;

test.describe('shared components', () => {
  test.beforeEach(async ({ visualPage, locale }) => {
    await visualPage.goto(localePath(locale, '/visual-harness'));
    await settle(visualPage);
  });

  for (const section of SECTIONS) {
    test(`${section}`, async ({ visualPage }) => {
      const target = visualPage.locator(`[data-visual="${section}"]`);
      await expect(target).toBeVisible();
      await expect(target).toHaveScreenshot(`${section}.png`);
    });
  }

  test('select, open menu with a selection', async ({ visualPage }) => {
    // The check indicator only renders for a selected item, and its offset is
    // paired with the item's inline padding on a different element - a pair
    // that can only go wrong in RTL.
    await visualPage.locator('#vh-select-selected').click();
    await expect(visualPage.getByRole('listbox')).toBeVisible();
    await expect(visualPage).toHaveScreenshot('select-open-selected.png');
  });

  test('select, open menu', async ({ visualPage }) => {
    await visualPage.locator('[data-visual-select]').click();
    // The menu is portalled to the body, so screenshot the viewport, not the
    // section - the content is not inside [data-visual="select"].
    const menu = visualPage.getByRole('listbox');
    await expect(menu).toBeVisible();
    await expect(visualPage).toHaveScreenshot('select-open.png');
  });

  test('dialog, open', async ({ visualPage }) => {
    await visualPage.locator('[data-visual-dialog-trigger]').click();
    const dialog = visualPage.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(visualPage).toHaveScreenshot('dialog-open.png');
  });

  test('dialog, close button at the inline end and footer buttons apart, in both directions', async ({
    visualPage,
    locale,
  }) => {
    // The screenshot's 1% tolerance absorbs a 16px icon moving sides, so the
    // logical placement (`end-4`, `sm:gap-sm`) is measured instead.
    await visualPage.locator('[data-visual-dialog-trigger]').click();
    const dialog = visualPage.getByRole('dialog');
    await expect(dialog).toBeVisible();
    const box = await dialog.boundingBox();
    const close = await dialog.getByRole('button', { name: 'Close' }).boundingBox();
    expect(box).not.toBeNull();
    expect(close).not.toBeNull();
    if (!box || !close) return;
    const closeCentre = close.x + close.width / 2 - box.x;
    if (locale === 'ar') expect(closeCentre).toBeLessThan(box.width / 2);
    else expect(closeCentre).toBeGreaterThan(box.width / 2);

    const keep = await dialog.getByRole('button', { name: 'Keep it' }).boundingBox();
    const cancel = await dialog.getByRole('button', { name: 'Cancel order' }).boundingBox();
    if (!keep || !cancel) throw new Error('footer buttons not laid out');
    // Below `sm` the footer stacks; from `sm` up the two buttons share a row with a gap.
    if (keep.y === cancel.y) {
      const [first, second] = keep.x < cancel.x ? [keep, cancel] : [cancel, keep];
      // `gap-sm` is 8px; the centred dialog lands on sub-pixels (7.94 measured).
      expect(second.x - (first.x + first.width)).toBeGreaterThan(7.5);
    }
  });

  test('button, focus ring', async ({ visualPage }) => {
    // Focus rings are the thing V8 fixed and the thing most likely to regress
    // silently, because nothing else renders differently.
    const button = visualPage.locator('[data-visual="button"] button').first();
    await button.focus();
    await expect(visualPage.locator('[data-visual="button"]')).toHaveScreenshot('button-focus.png');
  });

  test('input, focus ring', async ({ visualPage }) => {
    await visualPage.locator('#vh-input').focus();
    await expect(visualPage.locator('[data-visual="form"]')).toHaveScreenshot('input-focus.png');
  });
});
