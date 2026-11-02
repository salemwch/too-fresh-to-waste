import ar from '../../src/messages/ar.json';
import en from '../../src/messages/en.json';
import fr from '../../src/messages/fr.json';

import type { Page } from '@playwright/test';

import { test, expect, settle, localePath, waitForHydration } from './fixtures';

/**
 * The browser's own Back / Forward over a dirty form (DESIGN.md §15.6, §19-E52),
 * in a real browser against the production build: the Navigation API's
 * cancelable `navigate` event only exists there, and only a real App Router
 * shows whether cancelling it leaves Next.js on the page it was showing.
 *
 * History: the form page, then the harness by a client-side link. Back returns
 * to the form, which is filled in; Forward is then a step to another page of
 * the app, through the same document.
 */

const COPY = { en, fr, ar } as const;

/**
 * The toolbar's Forward. Playwright's `goForward` waits for the step to load,
 * which a cancelled step never does, so it is fired and not awaited; the
 * assertions that follow say what happened.
 */
function toolbarForward(page: Page): void {
  void page.goForward({ timeout: 5_000 }).catch(() => undefined);
}

test.describe('unsaved changes, browser history', () => {
  test('Forward over a dirty form asks first; "Keep editing" stays, "Discard and leave" goes', async ({
    visualPage: page,
    locale,
  }) => {
    const copy = COPY[locale].common.unsavedChanges;
    const form = localePath(locale, '/visual-harness/unsaved');
    const harness = localePath(locale, '/visual-harness');

    await page.goto(form);
    await settle(page);
    await waitForHydration(page, '#vh-unsaved');
    // Clean: the link goes straight through.
    await page.locator('[data-visual-unsaved-link]').click();
    await expect(page).toHaveURL(new RegExp(`${harness}$`));
    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`${form}$`));
    await waitForHydration(page, '#vh-unsaved');

    await page.locator('#vh-unsaved').fill('half-written');
    toolbarForward(page);
    const prompt = page.getByRole('dialog');
    await expect(prompt).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`${form}$`));

    await prompt.getByRole('button', { name: copy.stay }).click();
    await expect(prompt).toBeHidden();
    await expect(page).toHaveURL(new RegExp(`${form}$`));
    await expect(page.locator('#vh-unsaved')).toHaveValue('half-written');

    toolbarForward(page);
    await expect(prompt).toBeVisible();
    await prompt.getByRole('button', { name: copy.leave }).click();
    await expect(page).toHaveURL(new RegExp(`${harness}$`));
    await expect(page.locator('[data-visual-dialog-trigger]')).toBeVisible();

    // Back again: the form page is fresh, so nothing holds it.
    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`${form}$`));
    await expect(page.getByRole('dialog')).toBeHidden();
  });

  test('a link over a dirty form asks too, and the draft survives "Keep editing"', async ({
    visualPage: page,
    locale,
  }) => {
    const copy = COPY[locale].common.unsavedChanges;
    const form = localePath(locale, '/visual-harness/unsaved');
    await page.goto(form);
    await settle(page);
    await waitForHydration(page, '#vh-unsaved');
    await page.locator('#vh-unsaved').fill('half-written');
    await page.locator('[data-visual-unsaved-link]').click();
    const prompt = page.getByRole('dialog');
    await expect(prompt).toBeVisible();
    await prompt.getByRole('button', { name: copy.stay }).click();
    await expect(page).toHaveURL(new RegExp(`${form}$`));
    await expect(page.locator('#vh-unsaved')).toHaveValue('half-written');
  });
});
