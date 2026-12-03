import * as Haptics from 'expo-haptics';
import { useCallback, useEffect, useState, type ReactElement, type ReactNode } from 'react';
import { Platform, RefreshControl, View } from 'react-native';
import Animated, {
  cancelAnimation,
  Easing,
  interpolate,
  useAnimatedReaction,
  useAnimatedScrollHandler,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withSequence,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import { MONEY_LIVE } from '@/data/mode';
import { useMoney } from '@/money/MoneyProvider';
import { motion, usePalette } from '@/theme';

/** How far to pull before letting go reads the balance again. */
const PULL = 76;
/** The room the mark keeps open while the read runs. */
const HOLD = 60;
/** Never shorter than this, so it reads as an answer rather than a flicker. */
const MIN_MS = 900;
/** Never longer: a read that hangs lets the screen go back on its own. */
const MAX_MS = 10_000;

/** The mark's size, and its window on the 140-unit grid of src/components/Mark. */
const S = 30;
const K = S / 140;
const WIN = 52.5 * K;
const RIGHT = 65.6 * K;
const LEFT = 21.9 * K;
const TOP = 17.5 * K;
const BOTTOM = 70 * K;

/**
 * Pull to refresh, drawn as the Gloam mark. Pulling turns the tile up and opens
 * its window; past the line the window latches into its corner with a tick, and
 * letting go reads the balance again while the window goes round the tile's
 * corners. Android keeps its own refresh control, as people there expect.
 *
 * `top` is where the screen's first row sits; `spacer` goes first in the scroll
 * content and holds the room open while the read runs.
 */
export function usePullRefresh(top: number): {
  scroll: { onScroll?: ReturnType<typeof useAnimatedScrollHandler>; scrollEventThrottle?: number; refreshControl?: ReactElement };
  spacer: ReactNode;
  indicator: ReactNode;
} {
  const p = usePalette();
  const money = useMoney();
  const still = useReducedMotion();
  const [since, setSince] = useState(0);
  const on = since > 0;
  const pull = useSharedValue(0);
  const room = useSharedValue(0);
  const busy = useSharedValue(false);
  const lap = useSharedValue(0);
  const pop = useSharedValue(1);
  // 1 from letting go until the read is done, then eased back to 0 so the mark closes rather than vanishes.
  const held = useSharedValue(0);

  const refresh = money.refresh;
  const start = useCallback(() => {
    setSince(Date.now());
    refresh();
  }, [refresh]);

  // Done once a read finished after the pull (sample money has none: the short wait only).
  const live = MONEY_LIVE && money.status !== 'off';
  const landed = !live || money.readAt >= since;
  useEffect(() => {
    if (!on) return;
    const left = (landed ? MIN_MS : MAX_MS) - (Date.now() - since);
    const t = setTimeout(() => setSince(0), Math.max(0, left));
    return () => clearTimeout(t);
  }, [on, landed, since]);

  // While it reads, the window goes round the corners; done, it settles back and the room closes.
  useEffect(() => {
    if (on) {
      held.set(1);
      room.set(withTiming(HOLD, motion));
      if (!still) {
        const step = (to: number) => withTiming(to, { duration: 320, easing: Easing.inOut(Easing.cubic) });
        lap.set(0);
        lap.set(withRepeat(withSequence(step(1), step(2), step(3), step(4)), -1));
      }
      return;
    }
    cancelAnimation(lap);
    // Back to the top-right corner the short way (0 and 4 are the same corner).
    lap.set(withTiming(lap.get() < 2 ? 0 : 4, { duration: 220 }));
    held.set(withTiming(0, motion));
    room.set(withTiming(0, motion));
    busy.set(false);
  }, [on, still, room, lap, busy, held]);

  const tick = useCallback(() => Haptics.selectionAsync(), []);
  // A tick when the pull crosses the line, either way, like the slide to confirm.
  useAnimatedReaction(
    () => pull.value >= PULL,
    (past, was) => {
      if (was === null || past === was || busy.value) return;
      if (past) pop.set(withSequence(withTiming(1.12, { duration: 90 }), withSpring(1, { damping: 12 })));
      scheduleOnRN(tick);
    },
  );

  const onScroll = useAnimatedScrollHandler({
    onScroll: (e) => {
      pull.set(Math.max(0, -e.contentOffset.y));
    },
    onEndDrag: (e) => {
      if (busy.value || -e.contentOffset.y < PULL) return;
      busy.set(true);
      scheduleOnRN(start);
    },
  });

  const spacerStyle = useAnimatedStyle(() => ({ height: room.value }));

  const markStyle = useAnimatedStyle(() => {
    const gap = pull.value + room.value;
    const t = Math.max(held.value, Math.min(1, pull.value / PULL));
    return {
      opacity: Math.max(held.value, interpolate(gap, [10, 34], [0, 1], 'clamp')),
      transform: [
        { translateY: Math.max(0, (gap - S) / 2) },
        { scale: interpolate(t, [0, 1], [0.7, 1]) * pop.value },
        { rotate: `${still ? 0 : interpolate(t, [0, 1], [-90, 0])}deg` },
      ],
    };
  });

  const windowStyle = useAnimatedStyle(() => {
    const open = Math.max(held.value, Math.min(1, pull.value / PULL));
    const at = lap.value % 4;
    return {
      left: interpolate(at, [0, 1, 2, 3, 4], [RIGHT, RIGHT, LEFT, LEFT, RIGHT]),
      top: interpolate(at, [0, 1, 2, 3, 4], [TOP, BOTTOM, BOTTOM, TOP, TOP]),
      transform: [{ scale: interpolate(open, [0, 0.35, 1], [0, 0.2, 1], 'clamp') }],
    };
  });

  if (Platform.OS !== 'ios') {
    return {
      scroll: { refreshControl: <RefreshControl refreshing={on} onRefresh={start} colors={[p.ink]} progressBackgroundColor={p.surfaceRaised} /> },
      spacer: null,
      indicator: null,
    };
  }

  return {
    scroll: { onScroll, scrollEventThrottle: 16 },
    spacer: <Animated.View style={spacerStyle} />,
    indicator: (
      <View pointerEvents="none" style={{ position: 'absolute', top, left: 0, right: 0, alignItems: 'center' }} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <Animated.View style={[{ width: S, height: S, borderRadius: 39.4 * K, backgroundColor: p.ink }, markStyle]}>
          <Animated.View style={[{ position: 'absolute', width: WIN, height: WIN, borderRadius: 15.3 * K, backgroundColor: p.bg }, windowStyle]} />
        </Animated.View>
      </View>
    ),
  };
}
