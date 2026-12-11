/**
 * GoalChoice - where the customer's waiting gifts go (owner, 2026-12-11).
 *
 * One component for the three places it is offered: the top of
 * DonationImpact, the post-pickup sheet's thank-you block and (when it exists
 * in the app) the points-donation screen. Self-contained: it reads the waiting
 * gifts and sends the choice itself, so a host only places it.
 *
 * What it says, in order: the amount waiting, the five goals (select one), when
 * the 24 h end and which goal takes the gifts otherwise, that the choice is
 * final, and a confirm button naming the amount and the goal. One choice
 * covers every waiting gift (owner answer 2).
 *
 * Renders nothing while nothing waits, except to finish what it started: the
 * thank-you after a choice, and the "already given" refusal (the server's
 * 409, after which nothing waits any more).
 */

import { formatOfferPrice } from '@foodwaste/shared';
import React, { memo, useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';

import { Button, Icon, Text } from '@/design-system/components/atoms';
import { useTheme } from '@/design-system/providers';
import { colorTokens } from '@/design-system/tokens/colors';
import { spacingTokens } from '@/design-system/tokens/spacing';

import { GOAL_CATEGORIES, GOAL_CATEGORY_CONFIG } from '../constants/goalCategories';
import { useChooseDonationGoal, usePendingDonations } from '../hooks/useDonations';
import { hoursLeft } from '../utils/choiceDeadline';
import { goalChoiceErrorKey } from '../utils/choiceError';

import type { DonationGoal } from '../services/donationsApi';

const { base: sp, radius, touchTarget } = spacingTokens;

/** The goal icon tile: the category colour with a white glyph, as on DonationImpact. */
const TILE_SIZE = sp.xl;
const ON_TILE = colorTokens.base.neutral[0];

interface GoalOptionProps {
  goal: DonationGoal;
  selected: boolean;
  disabled: boolean;
  onSelect: (goal: DonationGoal) => void;
}

const GoalOption = memo(({ goal, selected, disabled, onSelect }: GoalOptionProps) => {
  const { t } = useTranslation();
  const theme = useTheme();
  const config = GOAL_CATEGORY_CONFIG[goal];
  const handlePress = useCallback(() => onSelect(goal), [onSelect, goal]);

  return (
    <Pressable
      onPress={handlePress}
      disabled={disabled}
      accessibilityRole='radio'
      accessibilityState={{ checked: selected, disabled }}
      accessibilityLabel={t(config.labelKey)}
      accessibilityHint={t('donations.choice.goalHint')}
      testID={`goal-choice-${goal}`}
      style={[
        styles.option,
        selected
          ? { borderColor: theme.colors.primary, backgroundColor: theme.colors.primaryContainer }
          : { borderColor: theme.colors.outlineVariant, backgroundColor: theme.colors.surface },
      ]}
    >
      <View style={[styles.tile, { backgroundColor: config.color }]}>
        <Icon name={config.icon} family='Ionicons' size={18} color={ON_TILE} />
      </View>
      <Text variant='body.medium' weight='semibold' style={styles.flexText}>
        {t(config.labelKey)}
      </Text>
      <Icon
        name={selected ? 'checkmark-circle' : 'ellipse-outline'}
        family='Ionicons'
        size={22}
        color={selected ? theme.colors.primary : theme.colors.onSurfaceVariant}
      />
    </Pressable>
  );
});
GoalOption.displayName = 'GoalOption';

interface GoalChoiceProps {
  /** The host's margins, on the root, so nothing is left when nothing renders. */
  style?: StyleProp<ViewStyle>;
}

const GoalChoiceComponent: React.FC<GoalChoiceProps> = ({ style }) => {
  const { t } = useTranslation();
  const theme = useTheme();
  const { data: pending } = usePendingDonations({ refetchOnMount: 'always' });
  const choose = useChooseDonationGoal();
  const [selected, setSelected] = useState<DonationGoal | null>(null);

  const select = useCallback((goal: DonationGoal) => setSelected(goal), []);
  const { mutate } = choose;
  const send = useCallback(() => {
    if (selected !== null) mutate(selected);
  }, [mutate, selected]);

  const goalLabel = (goal: DonationGoal): string => t(GOAL_CATEGORY_CONFIG[goal].labelKey);

  // The server's answer: every waiting gift has its goal.
  if (choose.isSuccess) {
    const done = choose.data;
    return (
      <View
        style={[styles.box, { backgroundColor: theme.colors.successContainer }, style]}
        accessibilityLiveRegion='polite'
        testID='goal-choice-sent'
      >
        <Text
          variant='body.medium'
          weight='semibold'
          style={{ color: theme.colors.onSuccessContainer }}
        >
          {t('donations.choice.sent', {
            amount: formatOfferPrice(done.amount, done.currency),
            goal: goalLabel(done.category),
          })}
        </Text>
      </View>
    );
  }

  const errorMessage = choose.error ? t(goalChoiceErrorKey(choose.error)) : null;
  const waiting = pending !== undefined && pending.count > 0;

  if (!waiting) {
    // Nothing waits any more after a refusal (409, read again): say why.
    if (errorMessage === null) return null;
    return (
      <View
        style={[styles.box, { backgroundColor: theme.colors.surfaceVariant }, style]}
        testID='goal-choice'
      >
        <Text
          variant='body.small'
          style={{ color: theme.colors.onSurface }}
          accessibilityRole='alert'
          accessibilityLiveRegion='polite'
        >
          {errorMessage}
        </Text>
      </View>
    );
  }

  const amount = formatOfferPrice(pending.amount, pending.currency);
  const hours = hoursLeft(pending.earliestDeadline, Date.now());
  const autoGoal = goalLabel(pending.autoGoalCategory);

  return (
    <View
      style={[
        styles.box,
        styles.outlined,
        { backgroundColor: theme.colors.surface, borderColor: theme.colors.outlineVariant },
        style,
      ]}
      testID='goal-choice'
    >
      <Text variant='cardTitle' accessibilityRole='header'>
        {t('donations.choice.title')}
      </Text>
      <Text variant='body.small' color='secondary'>
        {t('donations.choice.waiting', { amount })}
      </Text>

      {/* Named by the title above it, which a screen reader reads first. */}
      <View style={styles.options} accessibilityRole='radiogroup'>
        {GOAL_CATEGORIES.map(goal => (
          <GoalOption
            key={goal}
            goal={goal}
            selected={selected === goal}
            disabled={choose.isPending}
            onSelect={select}
          />
        ))}
      </View>

      {hours !== null ? (
        <Text variant='body.small' color='secondary' testID='goal-choice-deadline'>
          {hours === 0
            ? t('donations.choice.autoNow', { goal: autoGoal })
            : t('donations.choice.autoIn', { count: hours, goal: autoGoal })}
        </Text>
      ) : null}
      <Text variant='body.small' weight='semibold'>
        {t('donations.choice.final')}
      </Text>

      {errorMessage !== null ? (
        <Text
          variant='body.small'
          style={{ color: theme.colors.error }}
          accessibilityRole='alert'
          accessibilityLiveRegion='polite'
          testID='goal-choice-error'
        >
          {errorMessage}
        </Text>
      ) : null}

      <Button
        variant='primary'
        size='lg'
        fullWidth
        disabled={selected === null}
        loading={choose.isPending}
        onPress={send}
        testID='goal-choice-confirm'
      >
        {selected === null
          ? t('donations.choice.pickGoal')
          : t('donations.choice.confirm', { amount, goal: goalLabel(selected) })}
      </Button>
    </View>
  );
};

GoalChoiceComponent.displayName = 'GoalChoice';
export const GoalChoice = memo(GoalChoiceComponent);

const styles = StyleSheet.create({
  box: { borderRadius: radius.xl, padding: sp.md, gap: sp.sm },
  outlined: { borderWidth: 1 },
  options: { gap: sp.sm },
  option: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: sp[3],
    minHeight: touchTarget.minimum,
    paddingHorizontal: sp[3],
    paddingVertical: sp.sm,
    borderRadius: radius.lg,
    borderWidth: 1,
  },
  tile: {
    width: TILE_SIZE,
    height: TILE_SIZE,
    borderRadius: radius.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  flexText: { flex: 1 },
});
