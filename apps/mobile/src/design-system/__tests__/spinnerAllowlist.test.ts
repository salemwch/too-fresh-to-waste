/**
 * Spinner allowlist - the owner rule of 2026-11-01 (`.claude/rules/performance.md`
 * "No visible wait"): a wait is read ahead, answered at once, or shown as a
 * skeleton past 300 ms, never a spinner.
 *
 * The spinners left are a button's own feedback after a tap that moves money,
 * stock or an order, or sends a code, and the GPS waits. Each file and how
 * many it renders is listed here, so a new `<ActivityIndicator>` anywhere else
 * fails the suite. Add one only with the reason beside its entry. When one goes,
 * lower its count or drop the entry.
 */

import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative, sep } from 'path';

const SRC = join(__dirname, '..', '..');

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

const SPINNER = /<ActivityIndicator\b/gu;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === '__tests__' ? [] : sourceFiles(path);
    return /\.tsx$/u.test(name) && !/\.test\.tsx$/u.test(name) ? [path] : [];
  });
}

const found: Record<string, number> = {};
for (const path of sourceFiles(SRC)) {
  const count = readFileSync(path, 'utf8').match(SPINNER)?.length ?? 0;
  if (count > 0) found[relative(SRC, path).split(sep).join('/')] = count;
}

describe('spinner allowlist', () => {
  it('renders spinners only where the allowlist says, and no more than it says', () => {
    expect(found).toEqual(ALLOWED);
  });
});
