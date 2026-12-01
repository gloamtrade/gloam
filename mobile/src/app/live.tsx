import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { ScrollView, View } from 'react-native';
import Animated, { LinearTransition } from 'react-native-reanimated';

import { ease } from '@/theme';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Icon } from '@/components/Icon';
import { Orbit } from '@/components/Loaders';
import { Press } from '@/components/Press';
import { T } from '@/components/T';

/**
 * A look at the Live Activity before it runs on a phone (it needs a native
 * build). The real one is src/live/ArrivingActivity.tsx, drawn by iOS. Never
 * an amount, never a name: just that money is on its way and how long is left.
 */
const STEPS = [
  { detail: 'Deposit seen on Arbitrum', eta: '2 min', progress: 0.25 },
  { detail: 'Bringing it over', eta: '1 min', progress: 0.6 },
  { detail: 'Making it private', eta: '20 s', progress: 0.9 },
  { detail: 'Private now', eta: 'Done', progress: 1 },
];

export default function LivePreview() {
  const insets = useSafeAreaInsets();
  const [i, setI] = useState(0);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const t = setInterval(() => setI((v) => (v + 1) % STEPS.length), 2200);
    return () => clearInterval(t);
  }, []);
  const s = STEPS[i];
  const done = s.progress >= 1;

  return (
    <View style={{ flex: 1, backgroundColor: '#0E1512' }}>
      <ScrollView contentContainerStyle={{ paddingTop: insets.top + 8, paddingBottom: 40, alignItems: 'center' }}>
        {/* Dynamic Island: tap to expand */}
        <Press haptic="select" onPress={() => setOpen((v) => !v)} scaleTo={0.98}>
          <Animated.View
            layout={LinearTransition.duration(320).easing(ease)}
            style={{
              width: open ? 370 : 230,
              height: open ? 150 : 38,
              borderRadius: open ? 44 : 19,
              backgroundColor: '#000',
              paddingHorizontal: open ? 20 : 12,
              paddingVertical: open ? 16 : 0,
              justifyContent: 'center',
            }}>
            {open ? (
              <View style={{ gap: 12 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                  <Shield size={30} />
                  <T size={15} weight="medium" style={{ color: '#F4F5F6' }}>
                    {done ? 'Arrived' : 'Arriving'}
                  </T>
                  <T size={15} weight="medium" style={{ color: '#F4F5F6' }}>
                    {s.eta}
                  </T>
                </View>
                <T size={13} style={{ color: '#A3A7AE' }}>
                  {s.detail}
                </T>
                <Bar progress={s.progress} />
              </View>
            ) : (
              <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                <Shield size={20} />
                <T size={14} weight="medium" style={{ color: '#F4F5F6' }}>
                  {s.eta}
                </T>
              </View>
            )}
          </Animated.View>
        </Press>

        <T size={13} style={{ color: '#6B6F76', marginTop: 10 }}>
          Tap the island to expand it
        </T>

        <T size={84} weight="bold" style={{ color: '#F4F5F6', marginTop: 60, letterSpacing: -3 }}>
          9:41
        </T>
        <T size={18} style={{ color: '#C9CDD2' }}>
          Tuesday 1 December
        </T>

        {/* Lock Screen banner */}
        <View style={{ marginTop: 'auto', paddingTop: 220, width: '100%', paddingHorizontal: 12 }}>
          <View style={{ borderRadius: 26, backgroundColor: 'rgba(28,30,33,0.92)', padding: 16, gap: 12 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
              {done ? <Shield size={28} /> : <Orbit size={30} />}
              <View style={{ flex: 1 }}>
                <T size={16} weight="medium" style={{ color: '#F4F5F6' }}>
                  {done ? 'Arrived from Arbitrum' : 'Arriving from Arbitrum'}
                </T>
                <T size={13} style={{ color: '#A3A7AE' }}>
                  {s.detail}
                </T>
              </View>
              <T size={15} weight="medium" style={{ color: '#F4F5F6' }}>
                {s.eta}
              </T>
            </View>
            <Bar progress={s.progress} />
          </View>
          <T size={12} style={{ color: '#6B6F76', textAlign: 'center', marginTop: 12 }}>
            No amounts and no names, even on the Lock Screen.
          </T>
        </View>

        <Press haptic="select" onPress={() => router.back()} style={{ marginTop: 24, paddingVertical: 10, paddingHorizontal: 18, borderRadius: 20, backgroundColor: '#1B1D21' }}>
          <T size={15} weight="medium" style={{ color: '#F4F5F6' }}>
            Back to the app
          </T>
        </Press>
      </ScrollView>
    </View>
  );
}

function Shield({ size }: { size: number }) {
  return (
    <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: '#4FA174', alignItems: 'center', justifyContent: 'center' }}>
      <Icon name="seal" size={size * 0.62} color="#0B0C0E" />
    </View>
  );
}

function Bar({ progress }: { progress: number }) {
  return (
    <View style={{ height: 5, borderRadius: 3, backgroundColor: '#2A2D31', overflow: 'hidden' }}>
      <Animated.View layout={LinearTransition.duration(600)} style={{ width: `${Math.round(progress * 100)}%`, height: 5, borderRadius: 3, backgroundColor: '#4FA174' }} />
    </View>
  );
}
