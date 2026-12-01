import { router, usePathname } from 'expo-router';
import { useEffect, useSyncExternalStore } from 'react';
import { Platform, View } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { GlassFill } from '@/components/Glass';
import { Icon, type IconName } from '@/components/Icon';
import { Press } from '@/components/Press';
import { useSession } from '@/session';
import { motion, usePalette } from '@/theme';

/** The three places, with icons everyone already knows. */
const TABS: { href: '/' | '/history' | '/settings'; icon: IconName; label: string }[] = [
  { href: '/', icon: 'home', label: 'Home' },
  { href: '/history', icon: 'clock', label: 'Activity' },
  { href: '/settings', icon: 'gear', label: 'Settings' },
];

const ITEM = 88;
const PAD = 6;
const HEIGHT = 60;

/** Sits clear of the home indicator on iPhone and the gesture line on Android. */
const barBottom = (inset: number) => (Platform.OS === 'android' ? inset + 14 : Math.max(inset, 14));

/** Room to leave under scrolling content so the last row clears the bar. */
export function useBarSpace() {
  const insets = useSafeAreaInsets();
  return barBottom(insets.bottom) + HEIGHT + 24;
}

/** Trays count themselves in and out, so the bar can step aside while one is up. */
let open = 0;
const listeners = new Set<() => void>();
function emit() {
  for (const l of listeners) l();
}
export function useTrayPresence() {
  useEffect(() => {
    open += 1;
    emit();
    return () => {
      open = Math.max(0, open - 1);
      emit();
    };
  }, []);
}
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
const trayUp = () => open > 0;

/** Switches tab without stacking screens: each place is top level. */
export function goTab(href: (typeof TABS)[number]['href']) {
  router.replace(href);
}

export function TabBar() {
  const p = usePalette();
  const insets = useSafeAreaInsets();
  const path = usePathname();
  const { onboarded } = useSession();
  const hiddenByTray = useSyncExternalStore(subscribe, trayUp, trayUp);
  const index = TABS.findIndex((t) => t.href === path);
  const onTab = index >= 0 && onboarded;
  const show = onTab && !hiddenByTray;

  const x = useSharedValue(Math.max(index, 0) * ITEM);
  const shown = useSharedValue(show ? 1 : 0);
  useEffect(() => {
    if (index >= 0) x.set(withTiming(index * ITEM, motion));
  }, [index, x]);
  useEffect(() => {
    shown.set(withTiming(show ? 1 : 0, motion));
  }, [show, shown]);

  const bar = useAnimatedStyle(() => ({ opacity: shown.value, transform: [{ translateY: (1 - shown.value) * 24 }] }));
  const pill = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }] }));

  if (!onTab) return null;

  return (
    <Animated.View
      pointerEvents={show ? 'box-none' : 'none'}
      style={[{ position: 'absolute', left: 0, right: 0, bottom: barBottom(insets.bottom), alignItems: 'center' }, bar]}>
      <View
        accessibilityRole="tablist"
        style={{ flexDirection: 'row', padding: PAD, height: HEIGHT, borderRadius: HEIGHT / 2, overflow: 'hidden', borderWidth: 1, borderColor: p.line, shadowColor: '#000', shadowOpacity: 0.08, shadowRadius: 18, shadowOffset: { width: 0, height: 6 } }}>
        <GlassFill radius={HEIGHT / 2} />
        <Animated.View
          style={[{ position: 'absolute', left: PAD, top: PAD, width: ITEM, height: HEIGHT - PAD * 2, borderRadius: (HEIGHT - PAD * 2) / 2, backgroundColor: p.text }, pill]}
        />
        {TABS.map((t, i) => {
          const active = i === index;
          return (
            <Press
              key={t.href}
              haptic="select"
              scaleTo={0.92}
              accessibilityRole="tab"
              accessibilityLabel={t.label}
              accessibilityState={{ selected: active }}
              onPress={() => (active ? null : goTab(t.href))}
              style={{ width: ITEM, height: HEIGHT - PAD * 2, alignItems: 'center', justifyContent: 'center' }}>
              <Icon name={t.icon} size={22} color={active ? p.bg : p.textSoft} />
            </Press>
          );
        })}
      </View>
    </Animated.View>
  );
}
