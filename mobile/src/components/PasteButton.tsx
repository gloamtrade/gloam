/**
 * Paste without the "Allow Paste" prompt. On iOS 16 and later this is Apple's own
 * paste control, which reads the clipboard only when tapped and never asks. Where
 * that control isn't there (Android, older iOS) it falls back to reading the
 * clipboard on tap, which those systems allow without a prompt.
 */
import * as Clipboard from 'expo-clipboard';
import { View } from 'react-native';

import { Button } from '@/components/Button';
import { Press } from '@/components/Press';
import { T } from '@/components/T';
import { usePalette } from '@/theme';

type Props = {
  onText: (text: string) => void;
  /** 'pill' sits inside a field; 'button' matches a secondary Button. */
  look?: 'pill' | 'button';
};

const readText = async () => (await Clipboard.getStringAsync().catch(() => '')).trim();

export function PasteButton({ onText, look = 'pill' }: Props) {
  const p = usePalette();
  const take = (text: string | undefined) => {
    const t = (text ?? '').trim();
    if (t) onText(t);
  };

  if (Clipboard.isPasteButtonAvailable) {
    const pill = look === 'pill';
    return (
      <View style={pill ? undefined : { flex: 1 }}>
        <Clipboard.ClipboardPasteButton
          acceptedContentTypes={['plain-text']}
          displayMode={pill ? 'labelOnly' : 'iconAndLabel'}
          cornerStyle="capsule"
          backgroundColor={pill ? p.bg : p.surface}
          foregroundColor={p.text}
          onPress={(data) => {
            if (data.type === 'text') take(data.text);
          }}
          // Apple's control draws nothing (a blank tinted box) when its label doesn't fit; 72x32 was too small.
          style={pill ? { width: 90, height: 36 } : { width: '100%', height: 50 }}
        />
      </View>
    );
  }

  if (look === 'button') {
    return (
      <View style={{ flex: 1 }}>
        <Button label="Paste" kind="secondary" icon="copy" onPress={async () => take(await readText())} />
      </View>
    );
  }
  return (
    <Press
      haptic="select"
      hitSlop={8}
      onPress={async () => take(await readText())}
      style={{ height: 32, paddingHorizontal: 12, borderRadius: 16, justifyContent: 'center', backgroundColor: p.bg }}>
      <T size={13} weight="medium">
        Paste
      </T>
    </Press>
  );
}
