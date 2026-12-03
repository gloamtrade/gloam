import * as Haptics from 'expo-haptics';
import { Image } from 'expo-image';
import { useRef, useState } from 'react';
import { Platform, Pressable, View } from 'react-native';
import Animated, { interpolate, useAnimatedReaction, useAnimatedRef, useAnimatedScrollHandler, useAnimatedStyle, useSharedValue, type SharedValue } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import { usePalette } from '@/theme';

const FACE = 116;
const STEP = 124;

/**
 * Faces on a strip that you swipe through. The middle one sits in a fixed
 * ring, and the next face slides into it, so picking feels like flipping
 * through photos rather than tapping a grid.
 */
export function AvatarCarousel({ faces, onChange }: { faces: number[]; onChange: (face: number) => void }) {
  const p = usePalette();
  const [w, setW] = useState(0);
  const x = useSharedValue(0);
  const ref = useAnimatedRef<Animated.ScrollView>();
  const last = useRef(0);
  // The face in the ring, so a screen reader can say which one is picked.
  const [picked, setPicked] = useState(0);
  const pad = Math.max(0, (w - STEP) / 2);

  const onScroll = useAnimatedScrollHandler((e) => {
    x.value = e.contentOffset.x;
  });

  const land = (i: number) => {
    const at = Math.min(faces.length - 1, Math.max(0, i));
    if (at === last.current) return;
    last.current = at;
    setPicked(at);
    Haptics.selectionAsync();
    onChange(faces[at]);
  };

  useAnimatedReaction(
    () => Math.round(x.value / STEP),
    (i, prev) => {
      if (prev !== null && i !== prev) scheduleOnRN(land, i);
    },
  );

  const web = Platform.OS === 'web';

  return (
    <View style={{ alignSelf: 'stretch' }}>
      <View onLayout={(e) => setW(e.nativeEvent.layout.width)} style={{ height: FACE + 24 }}>
      {w > 0 ? (
        <>
          <Animated.ScrollView
            ref={ref}
            horizontal
            onScroll={onScroll}
            scrollEventThrottle={16}
            showsHorizontalScrollIndicator={false}
            snapToInterval={STEP}
            decelerationRate="fast"
            contentContainerStyle={{ paddingHorizontal: pad, alignItems: 'center' }}
            style={web ? ({ scrollSnapType: 'x mandatory' } as object) : undefined}>
            {faces.map((f, i) => (
              <Pressable
                key={`${f}-${i}`}
                accessibilityRole="button"
                accessibilityLabel={`Face ${i + 1} of ${faces.length}`}
                accessibilityState={{ selected: i === picked }}
                onPress={() => ref.current?.scrollTo({ x: i * STEP, animated: true })}
                style={[{ width: STEP, height: FACE + 24, alignItems: 'center', justifyContent: 'center' }, web ? ({ scrollSnapAlign: 'center' } as object) : null]}>
                <Face face={f} i={i} x={x} />
              </Pressable>
            ))}
          </Animated.ScrollView>
          <View pointerEvents="none" style={{ position: 'absolute', left: w / 2 - FACE / 2 - 5, top: 7, width: FACE + 10, height: FACE + 10, borderRadius: (FACE + 10) / 2, borderWidth: 2.5, borderColor: p.ink }} />
        </>
      ) : null}
      </View>
      <Dots n={faces.length} x={x} />
    </View>
  );
}

function Face({ face, i, x }: { face: number; i: number; x: SharedValue<number> }) {
  const style = useAnimatedStyle(() => {
    const d = [(i - 1) * STEP, i * STEP, (i + 1) * STEP];
    return {
      opacity: interpolate(x.value, d, [0.32, 1, 0.32], 'clamp'),
      transform: [{ scale: interpolate(x.value, d, [0.6, 1, 0.6], 'clamp') }],
    };
  });
  return (
    <Animated.View style={[{ width: FACE, height: FACE, borderRadius: FACE / 2, overflow: 'hidden' }, style]}>
      <Image source={face} style={{ flex: 1 }} transition={0} />
    </Animated.View>
  );
}

function Dots({ n, x }: { n: number; x: SharedValue<number> }) {
  return (
    <View style={{ marginTop: 12, flexDirection: 'row', justifyContent: 'center', gap: 5 }}>
      {Array.from({ length: n }).map((_, i) => (
        <Dot key={i} i={i} x={x} />
      ))}
    </View>
  );
}

function Dot({ i, x }: { i: number; x: SharedValue<number> }) {
  const p = usePalette();
  const style = useAnimatedStyle(() => {
    const d = [(i - 1) * STEP, i * STEP, (i + 1) * STEP];
    return {
      width: interpolate(x.value, d, [5, 16, 5], 'clamp'),
      opacity: interpolate(x.value, d, [0.3, 1, 0.3], 'clamp'),
    };
  });
  return <Animated.View style={[{ height: 5, borderRadius: 3, backgroundColor: p.ink }, style]} />;
}
