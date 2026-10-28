/**
 * Checkout's motion (DESIGN.md §19-E44, §8): React Native's own Animated on the
 * native driver, transform and opacity only, nothing that loops. Every value
 * rests at 1 (or 0 for a reaction), so with reduced motion on the screen simply
 * shows its final state.
 */

import { useLayoutEffect, useRef } from 'react';
import { Animated, Easing } from 'react-native';

import { motionTokens } from '@/design-system/tokens/motion';

const { spring, duration } = motionTokens;

/** `decelerate` (§8.2): elements entering the screen. */
const DECELERATE = Easing.bezier(0, 0, 0.2, 1);

/**
 * 0 -> 1 once each time play becomes true: the bag dropping into the hero,
 * the pin landing on the map. Starts at 0 when it is going to play, so the
 * first frame is not the finished state jumping back.
 */
export function useEntrance(
  play: boolean,
  reduceMotion: boolean,
  curve: 'spring' | 'timing' = 'spring',
): Animated.Value {
  const value = useRef(new Animated.Value(play ? 0 : 1)).current;
  const played = useRef(false);

  useLayoutEffect(() => {
    if (!play) {
      played.current = false;
      return undefined;
    }
    if (reduceMotion || played.current) {
      // Shown in place counts as played: turning reduced motion off later must
      // not replay an entrance the user has already seen.
      played.current = true;
      value.setValue(1);
      return undefined;
    }
    played.current = true;
    value.setValue(0);
    const animation =
      curve === 'spring'
        ? Animated.spring(value, { toValue: 1, ...spring.bouncy, useNativeDriver: true })
        : Animated.timing(value, {
            toValue: 1,
            duration: duration.normal,
            easing: DECELERATE,
            useNativeDriver: true,
          });
    let finished = false;
    animation.start(({ finished: done }) => {
      finished = done;
    });
    return () => {
      animation.stop();
      // Interrupted (StrictMode's double run, a settings change): not played.
      if (!finished) played.current = false;
    };
  }, [play, reduceMotion, curve, value]);

  return value;
}

/**
 * The answer to the user's own choice: when `selected` turns true after the
 * first render, the tile springs from 0.94 and `reaction` goes 0 -> 1 -> 0 for
 * the drawing to move with. Never on mount: a pre-selected default did not
 * just get chosen.
 */
export function useChoicePop(
  selected: boolean,
  reduceMotion: boolean,
): { scale: Animated.Value; reaction: Animated.Value } {
  const scale = useRef(new Animated.Value(1)).current;
  const reaction = useRef(new Animated.Value(0)).current;
  const previous = useRef(selected);

  useLayoutEffect(() => {
    const wasSelected = previous.current;
    previous.current = selected;
    if (!selected || wasSelected || reduceMotion) return undefined;

    scale.setValue(0.94);
    reaction.setValue(0);
    const animation = Animated.parallel([
      Animated.spring(scale, { toValue: 1, ...spring.bouncy, useNativeDriver: true }),
      Animated.sequence([
        Animated.timing(reaction, {
          toValue: 1,
          duration: duration.fast,
          easing: DECELERATE,
          useNativeDriver: true,
        }),
        Animated.spring(reaction, { toValue: 0, ...spring.bouncy, useNativeDriver: true }),
      ]),
    ]);
    animation.start();
    return () => {
      animation.stop();
      scale.setValue(1);
      reaction.setValue(0);
    };
  }, [selected, reduceMotion, scale, reaction]);

  return { scale, reaction };
}
