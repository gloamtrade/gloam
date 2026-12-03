import * as Haptics from 'expo-haptics';
import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { PASSKEY_HOME } from '@/data/platform';
import Animated, { FadeIn } from 'react-native-reanimated';

import { Button } from '@/components/Button';
import { Icon, type IconName } from '@/components/Icon';
import { DotMatrix } from '@/components/Loaders';
import { Press } from '@/components/Press';
import { Seal } from '@/components/Sealing';
import { T } from '@/components/T';
import { Tray } from '@/components/Tray';
import { useSession } from '@/session';
import { usePalette } from '@/theme';

export const WORDS = ['orbit', 'linen', 'quiet', 'harbor', 'velvet', 'ember', 'cobalt', 'meadow', 'signal', 'pocket', 'lantern', 'thistle'];

type Way = 'passkey' | 'email' | 'phrase';
type Step = 'choose' | 'words' | 'saving' | 'saved';

/** Back up from home or settings: passkey, email or written words. */
export function BackupTray({ onClose }: { onClose: () => void }) {
  const { setBackedUp } = useSession();
  const [way, setWay] = useState<Way>('passkey');
  const [step, setStep] = useState<Step>('choose');

  useEffect(() => {
    if (step !== 'saving') return;
    const t = setTimeout(() => {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setBackedUp(true);
      setStep('saved');
    }, 1800);
    return () => clearTimeout(t);
  }, [step, setBackedUp]);

  if (step === 'words') {
    return (
      <Tray title="Your recovery phrase" stepKey="words" onClose={onClose} onBack={() => setStep('choose')}>
        <Words />
        <View style={{ marginTop: 18 }}>
          <Button
            label="I wrote them down"
            onPress={() => {
              Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
              setBackedUp(true);
              setStep('saved');
            }}
          />
        </View>
      </Tray>
    );
  }

  if (step === 'saving') {
    return (
      <Tray title="" stepKey="saving" onClose={onClose}>
        <View style={{ alignItems: 'center', paddingVertical: 26, gap: 18 }}>
          <DotMatrix size={84} />
          <View style={{ alignItems: 'center', gap: 4 }}>
            <T size={20} weight="bold">
              {way === 'passkey' ? 'Saving your passkey' : 'Sealing your backup'}
            </T>
            <T size={14} tone="soft">
              {way === 'passkey' ? `To your ${PASSKEY_HOME}` : 'Encrypted before it leaves this phone'}
            </T>
          </View>
        </View>
      </Tray>
    );
  }

  if (step === 'saved') {
    return (
      <Tray title="" stepKey="saved" onClose={onClose}>
        <View style={{ alignItems: 'center', paddingVertical: 22, gap: 16 }}>
          <Seal done />
          <View style={{ alignItems: 'center', gap: 4 }}>
            <T size={20} weight="bold">
              {"You're backed up"}
            </T>
            <T size={14} tone="soft">
              {way === 'passkey' ? 'Your passkey brings it all back' : way === 'email' ? 'Your email and passkey bring it back' : 'Your 12 words bring it all back'}
            </T>
          </View>
        </View>
        <Button label="Done" onPress={onClose} />
      </Tray>
    );
  }

  return (
    <Tray title="Back it up" stepKey="choose" onClose={onClose}>
      <View style={{ paddingTop: 10, gap: 10 }}>
        <T size={14} tone="soft" style={{ marginBottom: 4 }}>
          So a lost phone never means lost money.
        </T>
        <Choice icon="key" title="Passkey" sub={`Saved to ${PASSKEY_HOME} on this phone`} picked={way === 'passkey'} tag="Recommended" onPress={() => setWay('passkey')} />
        <Choice icon="mail" title="Email backup" sub="Encrypted, only you can open it" picked={way === 'email'} onPress={() => setWay('email')} />
        <Choice icon="words" title="Recovery phrase" sub="12 words you write down" picked={way === 'phrase'} onPress={() => setWay('phrase')} />
        <View style={{ marginTop: 6 }}>
          <Button label="Back up now" onPress={() => setStep(way === 'phrase' ? 'words' : 'saving')} />
        </View>
      </View>
    </Tray>
  );
}

/** The twelve words, in order. */
export function Words() {
  const p = usePalette();
  return (
    <View style={{ paddingTop: 12 }}>
      <T size={14} tone="soft">
        Write these down in order. Anyone with them can take your money.
      </T>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', marginTop: 16, rowGap: 8, columnGap: 8 }}>
        {WORDS.map((w, i) => (
          <Animated.View key={w} entering={FadeIn.delay(i * 40)} accessible accessibilityLabel={`${i + 1}, ${w}`} style={{ width: '31.5%', flexDirection: 'row', gap: 6, alignItems: 'center', paddingVertical: 11, paddingHorizontal: 10, borderRadius: 14, backgroundColor: p.surface }}>
            <T size={12} tone="faint">
              {i + 1}
            </T>
            <T size={16} weight="medium">
              {w}
            </T>
          </Animated.View>
        ))}
      </View>
    </View>
  );
}

export function Choice({ icon, title, sub, onPress, picked, tag }: { icon: IconName; title: string; sub: string; onPress: () => void; picked?: boolean; tag?: string }) {
  const p = usePalette();
  return (
    <Press
      haptic="select"
      onPress={onPress}
      accessibilityState={picked === undefined ? undefined : { selected: picked }}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 14,
        padding: 14,
        borderRadius: 20,
        backgroundColor: p.surface,
        borderWidth: 1.5,
        borderColor: picked ? p.ink : p.surface,
      }}>
      <View style={{ width: 42, height: 42, borderRadius: 21, backgroundColor: p.surfaceRaised, alignItems: 'center', justifyContent: 'center' }}>
        <Icon name={icon} size={21} color={p.text} />
      </View>
      <View style={{ flex: 1 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <T size={16} weight="medium">
            {title}
          </T>
          {tag ? (
            <View style={{ paddingHorizontal: 8, paddingVertical: 2, borderRadius: 8, backgroundColor: p.ink }}>
              <T size={12} weight="medium" tone="onInk">
                {tag}
              </T>
            </View>
          ) : null}
        </View>
        <T size={14} tone="soft">
          {sub}
        </T>
      </View>
      {picked === undefined ? <Icon name="chevron" size={16} color={p.textFaint} /> : null}
    </Press>
  );
}
