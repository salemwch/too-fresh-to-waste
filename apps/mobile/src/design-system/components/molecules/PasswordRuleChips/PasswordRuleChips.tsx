/**
 * PasswordRuleChips - password requirements shown under the field as chips.
 *
 * Replaces PasswordStrengthIndicator's pop-up panel on sign-up (DESIGN.md
 * §19-E40). The rules are on screen before the first keystroke, so the user
 * knows them up front instead of discovering them in a panel that opens over
 * the form while they type.
 *
 * WHAT IT SHOWS
 * -------------
 * - A four-step bar for how many of the five basic rules are met.
 * - One chip per basic rule (12+ characters, upper case, lower case, number,
 *   symbol), ticked when met.
 * - The two "must not" rules (repeated characters, personal information) only
 *   when broken: listing rules the user has not broken is noise.
 * - No strength word ("Fair", "Good"): the owner removed it.
 *
 * VALIDITY IS NOT DECIDED HERE
 * ----------------------------
 * `usePasswordRules` stays the single source - the same rules, the same
 * `isValid`, mirroring the backend policy. This component only draws them and
 * reports `isValid` through `onValidityChange`, exactly as the panel did.
 */

import React, { memo, useEffect, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, View } from 'react-native';

import { usePasswordRules, type PasswordValidationContext } from '@/hooks/usePasswordRules';
import { haptic } from '@/utils/haptics';

import { useTheme } from '../../../providers';
import { colorTokens } from '../../../tokens/colors';
import { spacingTokens } from '../../../tokens/spacing';
import { typographyTokens } from '../../../tokens/typography';
import { Text } from '../../atoms/Text';

/** The five rules every password must meet, in the order they are shown. */
export const BASIC_RULE_IDS = [
  'minLength',
  'hasUppercase',
  'hasLowercase',
  'hasNumber',
  'hasSpecial',
] as const;

/** Rules that are only shown once broken. */
const GUARD_RULE_IDS = ['noRepeating', 'noPersonalInfo'] as const;

type RuleId = (typeof BASIC_RULE_IDS)[number] | (typeof GUARD_RULE_IDS)[number];

const SEGMENTS = 4;

/**
 * Bar level for the number of basic rules met: nothing typed shows an empty
 * bar, and all five fill it.
 */
export const levelFor = (typed: boolean, basicMet: number): number => {
  if (!typed) return 0;
  if (basicMet >= 5) return 4;
  if (basicMet === 4) return 3;
  if (basicMet === 3) return 2;
  return 1;
};

const LEVEL_COLORS: Record<number, string> = {
  1: colorTokens.base.error[500],
  2: colorTokens.base.warning[500],
  3: colorTokens.base.success[300],
  4: colorTokens.base.success[500],
};

export interface PasswordRuleChipsProps {
  password: string;
  /** Name and email, so a password containing them is refused here as on the server. */
  context?: PasswordValidationContext;
  onValidityChange?: (isValid: boolean) => void;
  testID?: string;
}

const PasswordRuleChipsComponent: React.FC<PasswordRuleChipsProps> = ({
  password,
  context,
  onValidityChange,
  testID = 'password-rule-chips',
}) => {
  const theme = useTheme();
  const { t } = useTranslation();
  const { isValid, isRuleMet } = usePasswordRules(password, context);

  useEffect(() => {
    onValidityChange?.(isValid);
  }, [isValid, onValidityChange]);

  // A tick when the password becomes valid, as the old strength panel gave.
  // Only on the change to valid: not on mount, not on every keystroke.
  const wasValid = useRef(isValid);
  useEffect(() => {
    if (isValid && !wasValid.current) haptic('success');
    wasValid.current = isValid;
  }, [isValid]);

  const typed = password.length > 0;
  const basicMet = BASIC_RULE_IDS.filter(id => isRuleMet(id)).length;
  const level = levelFor(typed, basicMet);
  const brokenGuards = useMemo(
    () => (typed ? GUARD_RULE_IDS.filter(id => !isRuleMet(id)) : []),
    [typed, isRuleMet],
  );

  const label = (id: RuleId): string => t(`auth.passwordRule.${id}`);

  return (
    <View style={styles.container} testID={testID}>
      <View
        style={styles.bar}
        accessible
        accessibilityRole='progressbar'
        accessibilityLabel={t('auth.passwordRulesProgress', { count: basicMet })}
        accessibilityHint={t('auth.a11yPasswordRulesHint')}
        accessibilityValue={{ min: 0, max: BASIC_RULE_IDS.length, now: basicMet }}
        testID={`${testID}-bar`}
      >
        {Array.from({ length: SEGMENTS }, (_unused, index) => (
          <View
            key={index}
            style={[
              styles.segment,
              {
                backgroundColor:
                  index < level
                    ? (LEVEL_COLORS[level] ?? theme.colors.outlineVariant)
                    : theme.colors.outlineVariant,
              },
            ]}
            testID={`${testID}-segment-${index}`}
          />
        ))}
      </View>

      <View style={styles.chips}>
        {BASIC_RULE_IDS.map(id => {
          const met = isRuleMet(id) && typed;
          return (
            <View
              key={id}
              style={[
                styles.chip,
                met ? styles.chipMet : { backgroundColor: theme.colors.surfaceVariant },
              ]}
              accessible
              accessibilityLabel={t(met ? 'auth.a11yRuleMet' : 'auth.a11yRuleUnmet', {
                rule: label(id),
              })}
              accessibilityHint={t('auth.a11yPasswordRuleHint')}
              testID={`${testID}-${id}`}
            >
              <Text
                variant='label.small'
                style={[
                  styles.chipText,
                  { color: met ? CHIP_MET_INK : theme.colors.onSurfaceVariant },
                ]}
              >
                {met ? `✓ ${label(id)}` : label(id)}
              </Text>
            </View>
          );
        })}
        {brokenGuards.map(id => (
          <View
            key={id}
            style={[styles.chip, { backgroundColor: theme.colors.errorContainer }]}
            accessible
            accessibilityLabel={t('auth.a11yRuleUnmet', { rule: label(id) })}
            accessibilityHint={t('auth.a11yPasswordRuleHint')}
            testID={`${testID}-${id}`}
          >
            <Text
              variant='label.small'
              style={[styles.chipText, { color: theme.colors.onErrorContainer }]}
            >
              {label(id)}
            </Text>
          </View>
        ))}
      </View>
    </View>
  );
};

/** Dark green on the pale green chip: 7.0:1. */
const CHIP_MET_INK = colorTokens.base.success[600];

export const PasswordRuleChips = memo(PasswordRuleChipsComponent);

const styles = StyleSheet.create({
  container: {
    gap: spacingTokens.base.sm,
  },
  bar: {
    flexDirection: 'row',
    gap: spacingTokens.base.xs,
  },
  segment: {
    flex: 1,
    height: spacingTokens.base.xs,
    borderRadius: spacingTokens.radius.xs,
  },
  chips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacingTokens.base.xs,
  },
  chip: {
    borderRadius: spacingTokens.radius.full,
    // xs, not sm: the five chips fit one line on a 360dp phone (owner request).
    paddingHorizontal: spacingTokens.base.xs,
    paddingVertical: spacingTokens.base.xs,
  },
  chipMet: {
    backgroundColor: colorTokens.base.success[50],
  },
  chipText: {
    letterSpacing: typographyTokens.letterSpacing.normal,
  },
});
