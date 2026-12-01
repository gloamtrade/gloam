import * as Haptics from 'expo-haptics';
import { useState } from 'react';
import { Pressable, View } from 'react-native';
import Animated, { useAnimatedStyle, withSpring } from 'react-native-reanimated';

import { T } from '@/components/T';
import { spring, usePalette } from '@/theme';

/** A segmented control whose pill slides to the chosen option. */
export function Segmented<V extends string>({ options, value, onChange, onCard }: { options: { value: V; label: string }[]; value: V; onChange: (v: V) => void; /** Sitting on a surface card: use the raised tone so the track still shows. */ onCard?: boolean }) {
  const p = usePalette();
  const [w, setW] = useState(0);
  const seg = w / options.length;
  const index = Math.max(0, options.findIndex((o) => o.value === value));
  const pill = useAnimatedStyle(() => ({ width: seg - 6, transform: [{ translateX: withSpring(index * seg, spring) }] }), [index, seg]);

  return (
    <View onLayout={(e) => setW(e.nativeEvent.layout.width)} style={{ height: 44, borderRadius: 22, backgroundColor: onCard ? p.bg : p.surface, flexDirection: 'row', padding: 3 }}>
      {w > 0 ? (
        <Animated.View style={[{ position: 'absolute', left: 3, top: 3, bottom: 3, borderRadius: 19, backgroundColor: p.surfaceRaised, borderWidth: 1, borderColor: p.line }, pill]} />
      ) : null}
      {options.map((o) => (
        <Pressable
          key={o.value}
          accessibilityRole="button"
          accessibilityState={{ selected: o.value === value }}
          onPress={() => {
            Haptics.selectionAsync();
            onChange(o.value);
          }}
          style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
          <T size={14} weight={o.value === value ? 'medium' : 'regular'} tone={o.value === value ? 'text' : 'soft'}>
            {o.label}
          </T>
        </Pressable>
      ))}
    </View>
  );
}
