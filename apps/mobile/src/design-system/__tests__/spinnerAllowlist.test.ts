/**
 * Spinner allowlist - the owner rule of 2026-11-01 (`.claude/rules/performance.md`
 * "No visible wait"): a wait is read ahead, answered at once, or shown as a
 * skeleton past 300 ms, never a spinner.
 *
 * The spinners left are a button's own feedback after a tap that moves money,
 * stock or an order, or sends a code, and the GPS waits. Each file and how
 * many it renders is listed here, so a new spinner anywhere else fails the
 * suite. Add one only with the reason beside its entry. When one goes, lower
 * its count or drop the entry.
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
  'or a skeleton past 300 ms. A spinner stays only on a tap that moves money, stock or an ' +
  'order, or sends a code; add one here only with its reason.';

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

/**
 * `loading` on a button (or Avatar / Card): pinned as found on 2026-11-06.
 * The entries under "Outside the rule" predate this check and are not in the
 * rule's list; each needs a reason or a way out of the spinner.
 */
const ALLOWED_LOADING_PROPS: Readonly<Record<string, number>> = {
  // Moves money, stock or an order.
  'features/driver/components/ConfirmCashSheet.tsx': 1, // cash collected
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
  // Outside the rule.
  'components/StorageRecoveryBanner.tsx': 1, // retry the storage
  'features/auth/screens/LoginScreen.tsx': 1, // sign in (MorphingButton)
  'features/auth/screens/RegisterScreen.tsx': 1, // create the account
  'features/driver/components/ReportProblemSheet.tsx': 1, // send a report
  'features/loyalty/components/SocialPostLinkBox.tsx': 1, // submit the post link
  'features/notifications/components/FavoriteBackSheet.tsx': 1, // "Yes, tell me"
  'features/orders/components/AfterPickupSheet.tsx': 1, // send the review
  'features/orders/components/ReviewModal.tsx': 1, // send the review
  'features/orders/screens/CheckoutScreen.tsx': 1, // retry loading the offer
  'features/orders/screens/ReportProblemScreen.tsx': 1, // send the report
  'features/profile/screens/PrivacyScreen.tsx': 2, // export my data, delete the account
  'features/profile/screens/ProfileScreen.tsx': 1, // sign out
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
