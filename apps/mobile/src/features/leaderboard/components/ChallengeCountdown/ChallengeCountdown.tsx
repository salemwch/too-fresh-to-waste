/**
 * ChallengeCountdown — days:hours:mins:secs until the challenge ends.
 *
 * Owns its own ticking state rather than taking a `countdown` prop.
 *
 * This is the point of the component. The tick fires once a second, and while
 * the value lived on LeaderboardScreen it sat in the ListHeader useMemo's
 * dependency array — so every second the whole header subtree was rebuilt:
 * both prize cards, the section header, and the podium with its FastImage
 * avatars. Keeping the state here means a tick re-renders four <Text> nodes and
 * nothing else.
 *
 * Renders null once the challenge has ended — the screen shows a different
 * state then, so a row of zeros would be wrong.
 */

import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, View } from 'react-native';

import { Text } from '@/design-system/components/atoms';

import {
  CHAMPION_GOLD,
  COUNTDOWN_SEGMENT_BG,
  COUNTDOWN_SEGMENT_BORDER,
  COUNTDOWN_SEPARATOR,
  TEXT_30,
} from '../../constants/palette';
import { getCountdown } from '../../utils/countdown';

const TICK_MS = 1000;

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  segment: {
    flex: 1,
    alignItems: 'center',
    paddingVertical: 10,
    backgroundColor: COUNTDOWN_SEGMENT_BG,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: COUNTDOWN_SEGMENT_BORDER,
  },
  num: {
    color: CHAMPION_GOLD,
  },
  label: {
    color: TEXT_30,
    marginTop: 3,
  },
  colon: {
    color: COUNTDOWN_SEPARATOR,
    paddingBottom: 10,
  },
});

export interface ChallengeCountdownProps {
  endDate: string | undefined;
}

const Segment: React.FC<{ value: number; label: string }> = ({ value, label }) => (
  <View style={styles.segment}>
    {/* The hero's countdown is its headline figure: the stat role, tabular. */}
    <Text variant='stat' style={styles.num}>
      {value}
    </Text>
    <Text variant='label.small' style={styles.label}>
      {label}
    </Text>
  </View>
);

export const ChallengeCountdown: React.FC<ChallengeCountdownProps> = ({ endDate }) => {
  const { t } = useTranslation();
  const [countdown, setCountdown] = useState(() => getCountdown(endDate));

  useEffect(() => {
    if (endDate == null) {
      setCountdown(null);
      return;
    }

    // Recompute immediately: a new endDate must not show the previous one's
    // value for up to a second.
    setCountdown(getCountdown(endDate));

    const interval = setInterval(() => setCountdown(getCountdown(endDate)), TICK_MS);
    return () => clearInterval(interval);
  }, [endDate]);

  if (countdown == null) return null;

  return (
    <View style={styles.row}>
      <Segment value={countdown.days} label={t('leaderboard.countdownDays')} />
      <Text variant='stat' style={styles.colon}>
        :
      </Text>
      <Segment value={countdown.hours} label={t('leaderboard.countdownHours')} />
      <Text variant='stat' style={styles.colon}>
        :
      </Text>
      <Segment value={countdown.mins} label={t('leaderboard.countdownMins')} />
      <Text variant='stat' style={styles.colon}>
        :
      </Text>
      <Segment value={countdown.secs} label={t('leaderboard.countdownSecs')} />
    </View>
  );
};
