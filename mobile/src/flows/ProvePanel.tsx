/**
 * Proving a payment from its receipt, with real money on (web Prove > Payment):
 * who it is for, the exact amount or only that it was at least the payment, and
 * how long it holds. The proof is made on this phone and shared as a
 * gloam.trade/verify link anyone can check without an account.
 */
import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import { useState } from 'react';
import { Share, TextInput, View } from 'react-native';

import { Button } from '@/components/Button';
import { Icon } from '@/components/Icon';
import { DotMatrix } from '@/components/Loaders';
import { Segmented } from '@/components/Segmented';
import { T } from '@/components/T';
import { Toggle } from '@/components/Toggle';
import { useMoney } from '@/money/MoneyProvider';
import type { PaymentProofOut } from '@/money/proofs';
import { font, usePalette } from '@/theme';

type Days = '1' | '7' | '30';

export function ProvePanel({ moveId }: { moveId: string }) {
  const p = usePalette();
  const { provePayment } = useMoney();
  const [open, setOpen] = useState(false);
  const [label, setLabel] = useState('');
  const [reveal, setReveal] = useState(false);
  const [days, setDays] = useState<Days>('7');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [made, setMade] = useState<PaymentProofOut | null>(null);
  const [copied, setCopied] = useState(false);

  if (!provePayment) return null;

  if (!open) {
    return (
      <View style={{ marginTop: 16 }}>
        <Button label="Prove this payment" kind="secondary" icon="seal" onPress={() => setOpen(true)} />
      </View>
    );
  }

  if (made) {
    const share = made.url ?? made.text;
    return (
      <View style={{ marginTop: 16, gap: 10 }}>
        <T size={14} tone="soft">
          {`A proof for ${made.verifier}. Anyone with it can check it at gloam.trade/verify.`}
        </T>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 12, paddingHorizontal: 14, borderRadius: 16, backgroundColor: p.surface }}>
          <Icon name="seal" size={18} color={p.textSoft} />
          <T size={14} tone="soft" numberOfLines={1} style={{ flex: 1 }}>
            {made.url ? 'gloam.trade/verify#proof=…' : 'gloampay1:…'}
          </T>
        </View>
        {made.url ? null : (
          <T size={12} tone="faint">
            Too long for a link: copy it and paste it at gloam.trade/verify.
          </T>
        )}
        <View style={{ flexDirection: 'row', gap: 10 }}>
          <Button
            label={copied ? 'Copied' : 'Copy'}
            kind="secondary"
            icon={copied ? 'check' : 'copy'}
            flex
            onPress={async () => {
              await Clipboard.setStringAsync(share);
              Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
              setCopied(true);
            }}
          />
          <Button label="Share" icon="share" flex onPress={() => Share.share({ message: share }).catch(() => {})} />
        </View>
      </View>
    );
  }

  const make = async () => {
    if (!label.trim()) {
      setProblem('Say who this proof is for.');
      return;
    }
    setProblem(null);
    setBusy(true);
    try {
      const expiresAt = Math.floor(Date.now() / 1000) + Number(days) * 24 * 3600;
      const out = await provePayment(moveId, { verifier: label, expiresAt, reveal });
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setMade(out);
    } catch (e) {
      setProblem(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={{ marginTop: 16, gap: 12 }}>
      <View style={{ height: 52, borderRadius: 16, backgroundColor: p.surface, justifyContent: 'center', paddingHorizontal: 16 }}>
        <TextInput
          maxFontSizeMultiplier={1.5}
          value={label}
          editable={!busy}
          onChangeText={(v) => {
            setLabel(v);
            setProblem(null);
          }}
          placeholder="Who is this for? e.g. Acme Bank"
          placeholderTextColor={p.textFaint}
          maxLength={64}
          style={{ fontFamily: font.regular, fontSize: 16, color: p.text }}
        />
      </View>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        <T size={14} style={{ flex: 1 }}>
          Show the exact amount
        </T>
        <Toggle value={reveal} onChange={setReveal} label="Show the exact amount" />
      </View>
      <Segmented<Days>
        value={days}
        onChange={setDays}
        options={[
          { value: '1', label: '1 day' },
          { value: '7', label: '7 days' },
          { value: '30', label: '30 days' },
        ]}
      />
      <T size={12} tone="faint">
        {reveal ? 'They see the amount, the date and the network.' : 'They see that it was at least the amount, the date and the network.'} It shows the payment was made, not that the money is still there, and never who paid or got it.
      </T>
      {problem ? (
        <T size={14} tone="danger" announce>
          {problem}
        </T>
      ) : null}
      {busy ? (
        <View style={{ alignItems: 'center', gap: 8, paddingVertical: 6 }}>
          <DotMatrix size={36} />
          <T size={14} tone="soft">
            Making the proof on this phone
          </T>
        </View>
      ) : (
        <Button label="Make the proof" kind={label.trim() ? 'primary' : 'secondary'} onPress={make} />
      )}
    </View>
  );
}
