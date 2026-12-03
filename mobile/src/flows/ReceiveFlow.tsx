import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import { useEffect, useState } from 'react';
import { Share, View } from 'react-native';

import { Button } from '@/components/Button';
import { Icon } from '@/components/Icon';
import { Keypad, nextAmount, TypedAmount } from '@/components/Keypad';
import { Press } from '@/components/Press';
import { QR } from '@/components/QR';
import { T } from '@/components/T';
import { Tray } from '@/components/Tray';
import { sampleCode, usd } from '@/data/mock';
import { Seal } from '@/components/Sealing';
import { networkNamed } from '@/data/networks';
import { NetworkList } from '@/flows/NetworkTray';
import { useSession } from '@/session';
import { MONEY_LIVE, PREVIEW_MONEY } from '@/data/mode';
import { useMoney } from '@/money/MoneyProvider';
import { useReceiveAddress } from '@/money/addresses';
import { PreviewNotice } from '@/components/PreviewNotice';
import { usePalette } from '@/theme';
import { Image } from 'expo-image';

type Step = 'show' | 'network' | 'request' | 'link';

export function ReceiveFlow({ onClose, onAdd, onClaim }: { onClose: () => void; onAdd: () => void; onClaim?: () => void }) {
  const p = usePalette();
  const [step, setStep] = useState<Step>('show');
  const [typed, setTyped] = useState('0');
  const [shake, setShake] = useState(0);
  const [copied, setCopied] = useState(false);
  const { startNetwork } = useSession();
  // Which network you'd like to be paid on; starts on the one Home is on, else your default.
  const [netName, setNetName] = useState(startNetwork);
  const net = networkNamed(netName);
  const { tag, name } = useReceiveAddress();
  const address = tag ?? '';

  // What the QR and Share hand over: the private receive address, which any Gloam app reads.
  const payMe = [`Pay me privately on Gloam, on ${net.name}.`, ...(name ? [`@${name}`] : []), address].join('\n');
  const value = Number(typed) || 0;

  const copy = async (text: string) => {
    await Clipboard.setStringAsync(text);
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    setCopied(true);
    setTimeout(() => setCopied(false), 1200);
  };

  if (step === 'show' && (PREVIEW_MONEY || !tag)) {
    return (
      <Tray title="Receive" stepKey="show" onClose={onClose}>
        {name ? (
          <T size={20} weight="medium" style={{ marginTop: 10 }}>
            @{name}
          </T>
        ) : null}
        {MONEY_LIVE ? (
          <PreviewNotice title="Your private address isn't here yet" sub="It shows once your private balance is open on this phone." />
        ) : (
          <PreviewNotice title="Receiving opens soon" sub="Your private address shows here once payments are switched on in the app." />
        )}
        <FromOwnWallet onPress={onAdd} />
        {MONEY_LIVE && onClaim ? <ClaimRow onPress={onClaim} /> : null}
      </Tray>
    );
  }

  if (step === 'show') {
    return (
      <Tray title="Receive" stepKey="show" onClose={onClose}>
        <View style={{ alignItems: 'center', paddingTop: 18 }}>
          <Press
            haptic="none"
            onLongPress={() => copy(address)}
            accessibilityRole="image"
            accessibilityLabel="Your private address as a QR code"
            accessibilityHint="Long press to copy the address"
            accessibilityActions={[{ name: 'longpress', label: 'Copy the address' }]}
            onAccessibilityAction={(e) => {
              if (e.nativeEvent.actionName === 'longpress') copy(address);
            }}
            style={{ padding: 18, borderRadius: 28, backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: p.line }}>
            <QR value={address} size={208} ink="#0B0C0E" paper="#FFFFFF" />
          </Press>
          {name ? (
            <T size={20} weight="medium" style={{ marginTop: 16 }}>
              @{name}
            </T>
          ) : null}
          <Press haptic="none" onPress={() => copy(address)} accessibilityLabel={copied ? 'Copied' : 'Copy your private address'} style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: name ? 4 : 16, padding: 4 }}>
            <T size={14} tone="soft">
              {copied ? 'Copied' : `${address.slice(0, 10)}…${address.slice(-6)}`}
            </T>
            <Icon name={copied ? 'check' : 'copy'} size={15} color={p.textSoft} />
          </Press>
          <Press
            haptic="select"
            onPress={() => setStep('network')}
            accessibilityLabel={`Network: ${net.name}`}
            style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 12, height: 36, paddingLeft: 6, paddingRight: 12, borderRadius: 18, backgroundColor: p.surface }}>
            <Image source={net.logo} style={{ width: 24, height: 24, borderRadius: 7 }} />
            <T size={14} weight="medium">
              {net.asset} on {net.name}
            </T>
            <View style={{ transform: [{ rotate: '90deg' }] }}>
              <Icon name="chevron" size={14} color={p.textSoft} />
            </View>
          </Press>
        </View>
        <View style={{ flexDirection: 'row', gap: 10, marginTop: 20 }}>
          <Button label="Request" kind="secondary" flex onPress={() => setStep('request')} />
          <Button label="Share" icon="share" flex onPress={() => Share.share({ message: payMe }).catch(() => {})} />
        </View>
        <FromOwnWallet onPress={onAdd} />
        {MONEY_LIVE && onClaim ? <ClaimRow onPress={onClaim} /> : null}
      </Tray>
    );
  }

  if (step === 'network') {
    return (
      <Tray title="Network" stepKey="network" onClose={onClose} onBack={() => setStep('show')}>
        <NetworkList
          value={net.name}
          onPick={(n) => {
            setNetName(n);
            setStep('show');
          }}
        />
      </Tray>
    );
  }

  if (step === 'request') {
    return (
      <Tray title="Request" stepKey="request" onClose={onClose} onBack={() => setStep('show')}>
        <View style={{ paddingTop: 18 }}>
          <TypedAmount value={typed} shakeKey={shake} />
          <T size={14} tone="faint" style={{ textAlign: 'center', marginTop: 4 }}>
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
              kind={value > 0 ? 'primary' : 'secondary'}
              onPress={() => {
                if (value <= 0) {
                  Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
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

  if (MONEY_LIVE) return <LiveRequestLink network={net.name} symbol={net.asset} amount={typed} value={value} onClose={onClose} onBack={() => setStep('request')} />;

  // The web app's short request link: gloam.trade/r#<letters and digits>, amount inside.
  const reqLink = `gloam.trade/r#${sampleCode(`req:${address}:${value}`, 28)}`;
  return (
    <Tray title="" stepKey="link" onClose={onClose} onBack={() => setStep('request')}>
      <View style={{ alignItems: 'center', paddingTop: 6, gap: 6 }}>
        <RequestCode link={`https://${reqLink}`} />
        <T size={14} tone="soft" style={{ marginTop: 10 }}>
          Request ready
        </T>
        <T size={44} weight="medium" tight>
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
      <View style={{ marginTop: 10 }}>
        <Button label="Done" kind="secondary" onPress={onClose} />
      </View>
    </Tray>
  );
}

/** Moving your own money in from a wallet or exchange lives here too, so Home needs one button for it. */
/** A real request link (gloam.trade/r#...) for this account's Gloam address, made by the money engine. */
function LiveRequestLink({ network, symbol, amount, value, onClose, onBack }: { network: string; symbol: string; amount: string; value: number; onClose: () => void; onBack: () => void }) {
  const p = usePalette();
  const { makeRequest } = useMoney();
  const [link, setLink] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!makeRequest) return;
    let live = true;
    makeRequest({ network, symbol, amount: value > 0 ? amount : undefined }).then(
      (l) => live && setLink(l),
      (e) => live && setProblem(e instanceof Error ? e.message : String(e)),
    );
    return () => {
      live = false;
    };
  }, [makeRequest, network, symbol, amount, value]);
  const shown = link ? link.slice(link.indexOf('//') + 2) : '';
  return (
    <Tray title="" stepKey="link" onClose={onClose} onBack={onBack}>
      <View style={{ alignItems: 'center', paddingTop: 6, gap: 6 }}>
        {link ? <RequestCode link={link} /> : <Seal done={false} size={64} />}
        <T size={14} tone="soft" style={{ marginTop: 10 }}>
          {link ? 'Request ready' : problem ? "Couldn't make the request" : 'Making the request'}
        </T>
        <T size={44} weight="medium" tight>
          ${usd(value).whole}.{usd(value).cents}
        </T>
        <T size={14} tone="soft">
          {`In ${symbol} on ${network}`}
        </T>
        {problem ? (
          <T size={14} tone="danger" announce style={{ textAlign: 'center', marginTop: 8 }}>
            {problem}
          </T>
        ) : link ? (
          <Press
            haptic="none"
            onPress={async () => {
              await Clipboard.setStringAsync(link);
              Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
              setCopied(true);
            }}
            accessibilityLabel="Copy the request link"
            style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 10, paddingVertical: 10, paddingHorizontal: 14, borderRadius: 14, backgroundColor: p.surface, maxWidth: '100%' }}>
            <Icon name={copied ? 'check' : 'link'} size={16} color={p.textSoft} />
            <T size={14} tone="soft" numberOfLines={1} style={{ flexShrink: 1 }}>
              {copied ? 'Copied' : shown}
            </T>
          </Press>
        ) : null}
      </View>
      <View style={{ marginTop: 22 }}>
        <Button
          label="Share link"
          icon="share"
          kind={link ? 'primary' : 'secondary'}
          onPress={() => link && Share.share({ message: `Pay me $${usd(value).whole}.${usd(value).cents} privately on Gloam: ${link}` }).catch(() => {})}
        />
      </View>
      <View style={{ marginTop: 10 }}>
        <Button label="Done" kind="secondary" onPress={onClose} />
      </View>
    </Tray>
  );
}

/** The request as a code, so someone standing next to you can scan it with Gloam and pay. Always dark on white. */
function RequestCode({ link }: { link: string }) {
  const p = usePalette();
  return (
    <View accessibilityLabel="QR code for this request" style={{ padding: 14, borderRadius: 24, backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: p.line }}>
      <QR value={link} size={156} ink="#0B0C0E" paper="#FFFFFF" />
    </View>
  );
}

/** Claiming a link someone sent: it lands in the private balance. */
function ClaimRow({ onPress }: { onPress: () => void }) {
  const p = usePalette();
  return (
    <Press haptic="select" onPress={onPress} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: 10, padding: 14, borderRadius: 18, backgroundColor: p.surface }}>
      <Icon name="link" size={20} color={p.text} />
      <T size={16} weight="medium" style={{ flex: 1 }}>
        Claim a link
      </T>
      <Icon name="chevron" size={14} color={p.textSoft} />
    </Press>
  );
}

function FromOwnWallet({ onPress }: { onPress: () => void }) {
  const p = usePalette();
  return (
    <Press haptic="select" onPress={onPress} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: 12, padding: 14, borderRadius: 18, backgroundColor: p.surface }}>
      <Icon name="wallet" size={20} color={p.text} />
      <T size={16} weight="medium" style={{ flex: 1 }}>
        From a wallet or exchange
      </T>
      <Icon name="chevron" size={14} color={p.textSoft} />
    </Press>
  );
}
