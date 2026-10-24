/**
 * usePasswordRules Hook
 *
 * Comprehensive password validation hook matching backend security requirements.
 * Provides real-time validation, strength scoring, and detailed feedback for UI rendering.
 *
 * Features:
 * - Real-time validation as user types
 * - Individual rule checking (length, uppercase, lowercase, numbers, special chars)
 * - Overall strength score (0-4) matching backend zxcvbn scoring
 * - Progress calculation for visual indicators
 * - Color coding for each rule state
 * - Common password detection
 * - Repeating character detection
 * - Personal info detection (email/name in password)
 *
 * Usage:
 * ```tsx
 * const { rules, strength, progress, isValid, getRuleColor } = usePasswordRules(password, {
 *   email: 'user@example.com',
 *   firstName: 'John',
 *   lastName: 'Doe'
 * });
 * ```
 *
 * @see apps/food-waste-backend/src/auth/services/password-policy.service.ts
 * @see apps/food-waste-backend/src/users/services/password-validation.service.ts
 */

import { useMemo } from 'react';

import { colorTokens } from '@/design-system/tokens/colors';

// ============================================================================
// Types & Interfaces
// ============================================================================

/**
 * Copy the hook hands out untranslated: an i18n key and its interpolation
 * values. The caller translates it where it is rendered, so the text follows a
 * language switch and the memo below does not have to depend on `t`.
 */
interface PasswordCopy {
  key: string;
  values: Readonly<Record<string, number>>;
}

export interface PasswordValidationContext {
  email?: string;
  firstName?: string;
  lastName?: string;
  phoneNumber?: string;
}

interface PasswordRule {
  id: string;
  label: PasswordCopy;
  description: PasswordCopy;
  isMet: boolean;
  icon: string;
  iconFamily: 'Ionicons';
  color: string;
}

interface PasswordStrength {
  score: number; // 0-4 (0 = very weak, 4 = very strong)
  label: PasswordCopy;
  color: string;
  progress: number; // 0-1 for progress bar
}

interface PasswordValidationResult {
  rules: PasswordRule[];
  strength: PasswordStrength;
  isValid: boolean;
  feedback: PasswordCopy[];
  getRuleColor: (ruleId: string) => string;
  getRuleIcon: (ruleId: string) => string;
  isRuleMet: (ruleId: string) => boolean;
}

// ============================================================================
// Constants
// ============================================================================

const PASSWORD_MIN_LENGTH = 12;
const PASSWORD_MAX_LENGTH = 128;
const MAX_REPEATING_CHARS = 2;

// Color palette for rule states - Uses design system tokens for consistency
const COLORS = {
  unmet: colorTokens.light.onSurfaceVariant, // Gray - rule not met
  met: colorTokens.base.primary[500], // Primary brand color - rule met
  error: colorTokens.base.error[500], // Red - error state
  warning: colorTokens.base.warning[500], // Orange - warning
  info: colorTokens.base.info[500], // Blue - info
};

// Strength level configuration - Uses design system tokens for consistency.
// Labels are i18n keys: a module-scope constant never holds translated text.
const STRENGTH_LEVELS = {
  0: {
    labelKey: 'auth.passwordStrengthLevel.veryWeak',
    color: colorTokens.base.error[500],
    progress: 0.2,
  },
  1: {
    labelKey: 'auth.passwordStrengthLevel.weak',
    color: colorTokens.base.error[300],
    progress: 0.4,
  },
  2: {
    labelKey: 'auth.passwordStrengthLevel.fair',
    color: colorTokens.base.warning[500],
    progress: 0.6,
  },
  3: {
    labelKey: 'auth.passwordStrengthLevel.good',
    color: colorTokens.base.primary[300],
    progress: 0.8,
  },
  4: {
    labelKey: 'auth.passwordStrengthLevel.excellent',
    color: colorTokens.base.primary[500],
    progress: 1.0,
  },
};

const NO_VALUES: Readonly<Record<string, number>> = Object.freeze({});

const copy = (key: string, values: Readonly<Record<string, number>> = NO_VALUES): PasswordCopy => ({
  key,
  values,
});

// ============================================================================
// Validation Functions
// ============================================================================

/**
 * Check if password contains at least one uppercase letter
 */
const hasUppercase = (password: string): boolean => /[A-Z]/.test(password);

/**
 * Check if password contains at least one lowercase letter
 */
const hasLowercase = (password: string): boolean => /[a-z]/.test(password);

/**
 * Check if password contains at least one number
 */
const hasNumber = (password: string): boolean => /\d/.test(password);

/**
 * Check if password contains at least one special character
 * Special chars: !@#$%^&*()_+-=[]{}|;:,.<>?
 */
const hasSpecialChar = (password: string): boolean =>
  /[!@#$%^&*()_+\-=[\]{};':"\\|,.<>/?]/.test(password);

/**
 * Check if password meets minimum length requirement
 */
const meetsMinLength = (password: string): boolean => password.length >= PASSWORD_MIN_LENGTH;

/** Shortest personal fragment worth matching — below this, false positives dominate. */
const MIN_PERSONAL_FRAGMENT = 3;

/**
 * True when the password embeds the user's own identity — their name, phone, or
 * the local part of their email.
 *
 * Mirrors the backend's passwordPolicyService, which already rejects these on
 * submit. Without the client-side check a user types their own email, sees every
 * rule turn green, and is then refused by the server with no explanation.
 */
const containsPersonalInfo = (password: string, context?: PasswordValidationContext): boolean => {
  if (!password || !context) return false;

  const haystack = password.toLowerCase();
  const emailLocalPart = context.email?.split('@')[0];
  // Digits only: a stored number may be +216 20 123 456 while the user types it unspaced.
  const phoneDigits = context.phoneNumber?.replace(/\D/g, '');

  const fragments = [context.firstName, context.lastName, emailLocalPart, phoneDigits];

  return fragments.some(fragment => {
    if (typeof fragment !== 'string') return false;
    const needle = fragment.toLowerCase().trim();
    return needle.length >= MIN_PERSONAL_FRAGMENT && haystack.includes(needle);
  });
};

/**
 * Check if password is within maximum length
 */
const withinMaxLength = (password: string): boolean => password.length <= PASSWORD_MAX_LENGTH;

/**
 * Check if password has too many repeating characters (aaa, 111)
 */
const hasRepeatingChars = (
  password: string,
  maxRepeating: number = MAX_REPEATING_CHARS,
): boolean => {
  for (let i = 0; i < password.length - maxRepeating; i++) {
    const char = password[i];
    let count = 1;

    for (let j = i + 1; j < password.length && password[j] === char; j++) {
      count++;
    }

    if (count > maxRepeating) {
      return true;
    }
  }

  return false;
};

/**
 * Estimate password strength (0-4) from Shannon entropy.
 * Replaces zxcvbn (~800 KB) with a zero-dependency calculation.
 * Pattern: count the character-set pool size, compute bits = len × log2(pool).
 * Thresholds (bits): <40 → 0, <55 → 1, <70 → 2, <90 → 3, ≥90 → 4.
 */
const calculateStrengthScore = (password: string): { score: number } => {
  if (!password) return { score: 0 };

  let pool = 0;
  if (/[a-z]/.test(password)) pool += 26;
  if (/[A-Z]/.test(password)) pool += 26;
  if (/\d/.test(password)) pool += 10;
  if (/[^a-zA-Z\d]/.test(password)) pool += 32;

  const entropy = password.length * Math.log2(pool || 1);

  if (entropy < 40) return { score: 0 };
  if (entropy < 55) return { score: 1 };
  if (entropy < 70) return { score: 2 };
  if (entropy < 90) return { score: 3 };
  return { score: 4 };
};

// ============================================================================
// Custom Hook
// ============================================================================

/**
 * usePasswordRules Hook
 *
 * Provides comprehensive password validation with real-time feedback
 *
 * @param password - The password string to validate
 * @param context - Optional context for personal info detection (email, firstName, lastName)
 * @returns Validation result with rules, strength, and helper functions
 */
export const usePasswordRules = (
  password: string = '',
  context?: PasswordValidationContext,
): PasswordValidationResult => {
  const result = useMemo(() => {
    // Define all password rules
    const rules: PasswordRule[] = [
      {
        id: 'minLength',
        label: copy('auth.passwordStrengthRule.minLength', { count: PASSWORD_MIN_LENGTH }),
        description: copy('validation.passwordMin', { min: PASSWORD_MIN_LENGTH }),
        isMet: meetsMinLength(password),
        icon: 'text',
        iconFamily: 'Ionicons',
        color: meetsMinLength(password) ? COLORS.met : COLORS.unmet,
      },
      {
        id: 'hasUppercase',
        label: copy('auth.passwordStrengthRule.hasUppercase'),
        description: copy('validation.passwordUppercase'),
        isMet: hasUppercase(password),
        icon: 'arrow-up',
        iconFamily: 'Ionicons',
        color: hasUppercase(password) ? COLORS.met : COLORS.unmet,
      },
      {
        id: 'hasLowercase',
        label: copy('auth.passwordStrengthRule.hasLowercase'),
        description: copy('validation.passwordLowercase'),
        isMet: hasLowercase(password),
        icon: 'arrow-down',
        iconFamily: 'Ionicons',
        color: hasLowercase(password) ? COLORS.met : COLORS.unmet,
      },
      {
        id: 'hasNumber',
        label: copy('auth.passwordStrengthRule.hasNumber'),
        description: copy('validation.passwordNumber'),
        isMet: hasNumber(password),
        icon: 'keypad',
        iconFamily: 'Ionicons',
        color: hasNumber(password) ? COLORS.met : COLORS.unmet,
      },
      {
        id: 'hasSpecial',
        label: copy('auth.passwordStrengthRule.hasSpecial'),
        description: copy('auth.passwordStrengthRuleHint.hasSpecial'),
        isMet: hasSpecialChar(password),
        icon: 'at',
        iconFamily: 'Ionicons',
        color: hasSpecialChar(password) ? COLORS.met : COLORS.unmet,
      },
      {
        id: 'noRepeating',
        label: copy('auth.passwordStrengthRule.noRepeating'),
        description: copy('auth.passwordStrengthRuleHint.noRepeating', {
          count: MAX_REPEATING_CHARS,
        }),
        isMet: !hasRepeatingChars(password) || password.length < 3,
        icon: 'repeat',
        iconFamily: 'Ionicons',
        color: !hasRepeatingChars(password) || password.length < 3 ? COLORS.met : COLORS.warning,
      },
      {
        id: 'noPersonalInfo',
        label: copy('auth.passwordStrengthRule.noPersonalInfo'),
        description: copy('auth.passwordStrengthRuleHint.noPersonalInfo'),
        isMet: !containsPersonalInfo(password, context),
        icon: 'person-remove',
        iconFamily: 'Ionicons',
        color: !containsPersonalInfo(password, context) ? COLORS.met : COLORS.warning,
      },
    ];

    // Check if password is valid (all basic rules met)
    // Basic rules: minLength, hasUppercase, hasLowercase, hasNumber, hasSpecial (indices 0-4)
    const basicRulesMet = rules.slice(0, 5).every(rule => rule.isMet);
    // Advanced rules: noRepeating (index 5), noPersonalInfo (index 6)
    const advancedRulesMet = rules.slice(5).every(rule => rule.isMet);

    // Count how many basic rules are satisfied
    const basicRulesMetCount = rules.slice(0, 5).filter(rule => rule.isMet).length;

    // Calculate strength using Apple's two-phase approach:
    // Phase 1: Show requirement progress (0-5 rules met)
    // Phase 2: Once all requirements met, show entropy-based strength
    let strength: PasswordStrength;

    if (!basicRulesMet) {
      // Phase 1: Requirements not yet complete
      // Show progress as "X of 5 requirements met". Passed as `count` so the
      // locale picks the plural form (French counts 0 and 1 as singular).
      const requirementProgress = basicRulesMetCount / 5; // 0.0 to 0.8 (max 4/5)

      strength = {
        score: basicRulesMetCount >= 4 ? 2 : basicRulesMetCount >= 3 ? 1 : 0,
        label: copy('auth.passwordRulesProgress', { count: basicRulesMetCount }),
        color:
          basicRulesMetCount >= 4
            ? STRENGTH_LEVELS[2].color
            : basicRulesMetCount >= 3
              ? STRENGTH_LEVELS[1].color
              : STRENGTH_LEVELS[0].color,
        progress: requirementProgress,
      };
    } else {
      // Phase 2: All requirements met - now show entropy-based strength
      const { score: entropyScore } = calculateStrengthScore(password);
      const strengthConfig =
        STRENGTH_LEVELS[entropyScore as keyof typeof STRENGTH_LEVELS] ?? STRENGTH_LEVELS[0];

      strength = {
        score: entropyScore,
        label: copy(strengthConfig.labelKey),
        color: strengthConfig.color,
        progress: strengthConfig.progress,
      };
    }

    const isValid =
      basicRulesMet && advancedRulesMet && withinMaxLength(password) && strength.score >= 2;

    // Generate feedback messages
    const feedback: PasswordCopy[] = [];

    if (password.length === 0) {
      feedback.push(copy('auth.passwordStrengthStartTyping'));
    } else if (!withinMaxLength(password)) {
      feedback.push(copy('validation.passwordMax', { max: PASSWORD_MAX_LENGTH }));
    } else if (!advancedRulesMet) {
      // Advanced rules failed (repeating characters, etc.)
      const failedRules = rules.slice(5).filter(r => !r.isMet);
      feedback.push(...failedRules.map(r => r.description));
    }

    // Helper functions
    const getRuleColor = (ruleId: string): string => {
      const rule = rules.find(r => r.id === ruleId);
      return rule?.color ?? COLORS.unmet;
    };

    const getRuleIcon = (ruleId: string): string => {
      const rule = rules.find(r => r.id === ruleId);
      return rule?.icon ?? 'circle';
    };

    const isRuleMet = (ruleId: string): boolean => {
      const rule = rules.find(r => r.id === ruleId);
      return rule ? rule.isMet : false;
    };

    return {
      rules,
      strength,
      isValid,
      feedback,
      getRuleColor,
      getRuleIcon,
      isRuleMet,
    };
  }, [password, context]);

  return result;
};
