import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import { useState } from 'react';
import { Share, View } from 'react-native';

import { Button } from '@/components/Button';
import { CoinStack } from '@/components/Coins';
import { Icon } from '@/components/Icon';
import { Keypad, nextAmount, TypedAmount } from '@/components/Keypad';
import { Press } from '@/components/Press';
import { QR } from '@/components/QR';
import { T } from '@/components/T';
import { Tray } from '@/components/Tray';
import { me, sampleCode, usd } from '@/data/mock';
import { Seal } from '@/components/Sealing';
import { NETWORKS } from '@/data/networks';
import { PREVIEW_MONEY } from '@/data/mode';
import { PreviewNotice } from '@/components/PreviewNotice';
import { usePalette } from '@/theme';

type Step = 'show' | 'request' | 'link';

export function ReceiveFlow({ onClose }: { onClose: () => void }) {
  const p = usePalette();
  const [step, setStep] = useState<Step>('show');
  const [typed, setTyped] = useState('0');
  const [shake, setShake] = useState(0);
  const [copied, setCopied] = useState(false);

  // What the QR and Share hand over: the private receive address, which any Gloam app reads.
  const payMe = `Pay me privately on Gloam.\n@${me.name}\n${me.address}`;
  const value = Number(typed) || 0;

  const copy = async (text: string) => {
    await Clipboard.setStringAsync(text);
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    setCopied(true);
    setTimeout(() => setCopied(false), 1200);
  };

  if (step === 'show' && PREVIEW_MONEY) {
    return (
      <Tray title="Receive" stepKey="show" onClose={onClose}>
        <T size={22} weight="medium" style={{ marginTop: 10 }}>
          @{me.name}
        </T>
        <PreviewNotice title="Receiving opens soon" sub="Your private address shows here once payments are switched on in the app." />
      </Tray>
    );
  }

  if (step === 'show') {
    return (
      <Tray title="Receive" stepKey="show" onClose={onClose}>
        <View style={{ alignItems: 'center', paddingTop: 18 }}>
          <Press haptic="none" onLongPress={() => copy(me.address)} style={{ padding: 18, borderRadius: 28, backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: p.line }}>
            <QR value={me.address} size={208} ink="#0B0C0E" paper="#FFFFFF" />
          </Press>
          <T size={22} weight="medium" style={{ marginTop: 16 }}>
            @{me.name}
          </T>
          <Press haptic="none" onPress={() => copy(me.address)} style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 4, padding: 4 }}>
            <T size={14} tone="soft">
              {copied ? 'Copied' : `${me.address.slice(0, 10)}…${me.address.slice(-6)}`}
            </T>
            <Icon name={copied ? 'check' : 'copy'} size={15} color={p.textSoft} />
          </Press>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 10 }}>
            <CoinStack size={20} />
            <T size={14} tone="soft">
              USDC, USDT or USDG on {NETWORKS.length} networks
            </T>
          </View>
        </View>
        <View style={{ flexDirection: 'row', gap: 10, marginTop: 20 }}>
          <Button label="Request" kind="secondary" flex onPress={() => setStep('request')} />
          <Button label="Share" icon="share" flex onPress={() => Share.share({ message: payMe }).catch(() => {})} />
        </View>
      </Tray>
    );
  }

  if (step === 'request') {
    return (
      <Tray title="Request" stepKey="request" onClose={onClose} onBack={() => setStep('show')}>
        <View style={{ paddingTop: 18 }}>
          <TypedAmount value={typed} shakeKey={shake} />
          <T size={15} tone="faint" style={{ textAlign: 'center', marginTop: 4 }}>
            They pay in USDC, USDT or USDG
          </T>
          <Keypad
            onKey={(k) => {
              const n = nextAmount(typed, k);
              if (n === null) {
                Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
                setShake((s) => s + 1);
              } else setTyped(n);
            }}
          />
          <View style={{ marginTop: 10 }}>
            <Button
              label="Make link"
              onPress={() => {
                if (value <= 0) {
                  setShake((s) => s + 1);
                  return;
                }
                setStep('link');
              }}
            />
          </View>
        </View>
      </Tray>
    );
  }

  // The web app's short request link: gloam.trade/r#<letters and digits>, amount inside.
  const reqLink = `gloam.trade/r#${sampleCode(`req:${me.address}:${value}`, 28)}`;
  return (
    <Tray title="" stepKey="link" onClose={onClose} onBack={() => setStep('request')}>
      <View style={{ alignItems: 'center', paddingTop: 6, gap: 6 }}>
        <Seal done size={64} />
        <T size={15} tone="soft" style={{ marginTop: 10 }}>
          Request ready
        </T>
        <T size={40} weight="medium" tight>
          ${usd(value).whole}.{usd(value).cents}
        </T>
        <Press haptic="none" onPress={() => copy(`https://${reqLink}`)} accessibilityLabel="Copy the request link" style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 10, paddingVertical: 10, paddingHorizontal: 14, borderRadius: 14, backgroundColor: p.surface, maxWidth: '100%' }}>
          <Icon name={copied ? 'check' : 'link'} size={16} color={p.textSoft} />
          <T size={14} tone="soft" numberOfLines={1} style={{ flexShrink: 1 }}>
            {copied ? 'Copied' : reqLink}
          </T>
        </Press>
      </View>
      <View style={{ marginTop: 22 }}>
        <Button label="Share link" icon="share" onPress={() => Share.share({ message: `Pay me $${usd(value).whole}.${usd(value).cents} privately on Gloam: https://${reqLink}` }).catch(() => {})} />
      </View>
    </Tray>
  );
}
