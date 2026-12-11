/**
 * Spinner allowlist - the owner rule of 2026-11-01 (`.claude/rules/performance.md`
 * "No visible wait"): a wait is read ahead, answered at once, or shown as a
 * skeleton past 300 ms, never a spinner.
 *
 * A spinner stays only as a button's own feedback after a tap that can fail
 * and whose answer decides what the user sees next, or whose input must
 * survive a failure. A wait that is local and negligible, or that an existing
 * pattern already covers (a skeleton, an answer at once), has none. The
 * categories, each named above its entries below:
 * - moves money, stock or an order;
 * - sends a code or changes a credential;
 * - signs in or creates the account;
 * - ends the session or the account;
 * - hands the user their data;
 * - sends what the user wrote or chose;
 * - recovers the app's storage;
 * - "use my location" (a GPS fix cannot be read ahead).
 * Each file and how many it renders is listed here, so a new spinner anywhere
 * else fails the suite. Add one only under a category, with its reason beside
 * the entry. When one goes, lower its count or drop the entry.
 *
 * Two ways to draw one, counted apart:
 * - `<ActivityIndicator>` written out;
 * - a `loading` prop on a component that turns it into a spinner (`Button`,
 *   `MorphingButton` and any other `*Button`, `Avatar`, `Card`). Read from the
 *   parsed JSX, so `loading`, `loading={x}` and a prop on a later line all count.
 */

import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative, sep } from 'path';

import ts from 'typescript';

const SRC = join(__dirname, '..', '..');
const RULE =
  '.claude/rules/performance.md "No visible wait": a wait is read ahead, answered at once, ' +
  'or a skeleton past 300 ms. A spinner stays only on a tap that can fail and whose answer ' +
  'decides the next screen, or whose input must survive a failure; add one here only under ' +
  'a category, with its reason.';

const ALLOWED: Readonly<Record<string, number>> = {
  // The primitives: BusyIndicator is the delayed background indicator itself;
  // Button's `loading` is the after-tap feedback; Avatar and Card take a
  // `loading` prop that no screen passes today.
  'design-system/components/atoms/BusyIndicator/BusyIndicator.tsx': 1,
  'design-system/components/atoms/Button/Button.tsx': 1,
  'design-system/components/atoms/Avatar/Avatar.tsx': 1,
  'design-system/components/atoms/Card/Card.tsx': 1,
  // After-tap feedback on actions that move money, stock or an order.
  'features/orders/screens/CheckoutScreen.tsx': 1, // place order
  'features/orders/components/KonnectPaymentSheet.tsx': 1, // the payment page
  'features/orders/components/PaymentStatusCard.tsx': 1, // payment status
  'features/leaderboard/components/DiscountClaimModal.tsx': 1, // claim
  'features/leaderboard/components/WinnerCelebrationModal.tsx': 1, // claim the prize
  'features/driver/screens/DriverActiveOrderScreen.tsx': 3, // deliver, pick up, unassign
  'features/driver/screens/DriverOrderDetailScreen.tsx': 1, // accept
  // Sends a code or changes a credential.
  'features/orders/components/PhoneVerificationModal.tsx': 1,
  'features/auth/screens/ForceChangePasswordScreen.tsx': 1,
  // "Use my location": a GPS fix cannot be read ahead.
  'features/search/components/LocationFilterModal/LocationFilterModal.tsx': 1,
};

/** `loading` on a button (or Avatar / Card), by category. */
const ALLOWED_LOADING_PROPS: Readonly<Record<string, number>> = {
  // Moves money, stock or an order.
  // "Can't complete delivery" fails the delivery (`failDelivery`) and books the
  // float's loss; the sheet stays open with the answers on a refusal.
  'features/driver/components/ReportProblemSheet.tsx': 1,
  'features/orders/components/ConfirmPickupSection/ConfirmPickupSection.tsx': 1, // pick up
  'features/orders/components/OrderSupportSection.tsx': 1, // cancel the order
  'features/orders/components/PaymentStatusCard.tsx': 1, // open the payment page
  // Sends a code or changes a credential.
  'design-system/components/molecules/ResendVerificationModal/ResendVerificationModal.tsx': 1,
  'features/auth/screens/ForgotPasswordScreen.tsx': 2, // send the reset code
  'features/auth/screens/MFAVerificationScreen.tsx': 1, // verify the code
  'features/auth/screens/ResetPasswordScreen.tsx': 1, // change the password
  'features/auth/screens/VerifyEmailScreen.tsx': 2, // resend the code
  'features/auth/screens/VerifyPhoneScreen.tsx': 3, // send, verify, resend the code
  'features/profile/screens/SecurityScreen.tsx': 1, // change the password
  // Two-step: turn on and continue with the password (re-authenticate),
  // confirm the first code, turn off or make new backup codes with a code.
  // A refusal keeps the step open (the password, the secret on screen).
  'features/profile/components/TwoStepSection.tsx': 4,
  // Signs in or creates the account: the answer picks the next screen (MFA,
  // verify the email, locked, a field error, the app), and what was typed
  // stays on the form after a failure.
  'features/auth/screens/LoginScreen.tsx': 1, // sign in (MorphingButton)
  'features/auth/screens/RegisterScreen.tsx': 1, // create the account
  // Ends the session or the account: the auth screens come only once the
  // work is done. Sign out awaits POST /auth/logout and the Keychain clear
  // before the flow state flips; delete awaits DELETE /auth/me, and a refused
  // deletion leaves the user signed in.
  'features/profile/screens/ProfileScreen.tsx': 1, // sign out
  // The confirm of the re-authentication step (ReauthConfirmStep): signs
  // another device, or every other device, out (Security, the row stays until
  // the server ends its session) or deletes the account (Privacy, awaits
  // DELETE /auth/me). A refusal keeps the step open, and the password field
  // with it. One spinner per step: the row and Delete buttons only disable.
  'features/profile/components/ReauthConfirmStep.tsx': 1,
  // "Export my data" (next category).
  'features/profile/screens/PrivacyScreen.tsx': 1,
  // Hands the user their data: "export my data" (PrivacyScreen, counted
  // above) waits for the server's export, and its answer is the share sheet,
  // or a message that it failed or is too large to share.
  // Sends what the user wrote or chose: a refusal keeps it on screen to send
  // again.
  // Stars and tags (a review has no free text); the answer closes the sheet
  // or says why not inline, and a review earns points.
  'features/orders/components/AfterPickupSheet.tsx': 1, // send the review
  'features/orders/components/ReviewModal.tsx': 1, // send the review
  'features/orders/screens/ReportProblemScreen.tsx': 1, // the problem report, its text and photo
  // A driver's report that keeps the order (reason, note, GPS fix): a refusal
  // (no location, the per-order limit) is said in the sheet, answers kept.
  'features/driver/components/DriverReportSheet.tsx': 1,
  'features/loyalty/components/SocialPostLinkBox.tsx': 1, // the post link, which earns points
  // The goal of every waiting gift (money, and final): the answer is the
  // thank-you or why not, and the selected goal stays to send again.
  'features/donations/components/GoalChoice.tsx': 1, // send the goal choice
  // Recovers the app's storage: "Try again" awaits the keystore (read, maybe
  // a key write), the store opens and the migration, which is not reliably
  // under 300 ms, and the answer decides whether the app leaves recovery.
  // "Reset saved data", once confirmed, empties the stores and does the same
  // open. Each spins only for its own action.
  'components/StorageRecoveryBanner.tsx': 2, // try again, reset saved data
};

const SPINNER = /<ActivityIndicator\b/gu;
/** Components whose `loading` prop draws a spinner. */
const SPINS_WHEN_LOADING = /^(?:[A-Za-z]*Button|Avatar|Card)$/u;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === '__tests__' ? [] : sourceFiles(path);
    return /\.tsx$/u.test(name) && !/\.test\.tsx$/u.test(name) ? [path] : [];
  });
}

/** How many `loading` props the file passes to a component that spins with it. */
function loadingPropSpinners(path: string, text: string): number {
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, false, ts.ScriptKind.TSX);
  let count = 0;
  const visit = (node: ts.Node): void => {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = node.tagName.getText(source).split('.').pop() ?? '';
      const passesLoading = node.attributes.properties.some(
        p => ts.isJsxAttribute(p) && p.name.getText(source) === 'loading',
      );
      if (passesLoading && SPINS_WHEN_LOADING.test(tag)) count += 1;
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return count;
}

const foundIndicators: Record<string, number> = {};
const foundLoadingProps: Record<string, number> = {};
for (const path of sourceFiles(SRC)) {
  const file = relative(SRC, path).split(sep).join('/');
  const text = readFileSync(path, 'utf8');
  const indicators = text.match(SPINNER)?.length ?? 0;
  if (indicators > 0) foundIndicators[file] = indicators;
  const props = loadingPropSpinners(path, text);
  if (props > 0) foundLoadingProps[file] = props;
}

/** One line per file whose count differs from the list, each naming the rule. */
function departures(
  found: Readonly<Record<string, number>>,
  allowed: Readonly<Record<string, number>>,
  what: string,
): string[] {
  const files = [...new Set([...Object.keys(found), ...Object.keys(allowed)])].sort();
  return files
    .filter(file => (found[file] ?? 0) !== (allowed[file] ?? 0))
    .map(
      file =>
        `${file}: ${found[file] ?? 0} ${what}, the allowlist says ${allowed[file] ?? 0}. ${RULE}`,
    );
}

describe('spinner allowlist', () => {
  it('renders <ActivityIndicator> only where the allowlist says, and no more than it says', () => {
    expect(departures(foundIndicators, ALLOWED, '<ActivityIndicator>')).toEqual([]);
  });

  it('passes `loading` to a button (or Avatar / Card) only where the allowlist says', () => {
    expect(departures(foundLoadingProps, ALLOWED_LOADING_PROPS, '`loading` spinner(s)')).toEqual(
      [],
    );
  });

  it('counts a `loading` prop in each form it is written', () => {
    const count = (code: string) => loadingPropSpinners('probe.tsx', code);
    expect(count('<Button loading={busy}>Go</Button>')).toBe(1);
    expect(count('<Button\n  variant="primary"\n  loading\n/>')).toBe(1);
    expect(count('<MorphingButton loading={x} />')).toBe(1);
    expect(count('<Atoms.Button loading={x} />')).toBe(1);
    expect(count('<Button icon={<Icon />} loading={x} />')).toBe(1);
    // Not a spinner: a gate's fallback element, a modal's own skeleton.
    expect(count('<PersistGate loading={null} persistor={p} />')).toBe(0);
    expect(count('<OrderSuccessModal loading={x} />')).toBe(0);
    expect(count('<Button disabled={busy} />')).toBe(0);
  });
});
