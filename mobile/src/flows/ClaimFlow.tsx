/**
 * Claiming a link someone sent (gloam.trade/c#...) into this account, with real
 * money on. The phone reads the link, checks the vault (landed, not claimed),
 * proves moving all of it to a fresh note only this account knows, and
 * dry-runs that, before the slide. Sending happens only with MONEY_SEND_LIVE on.
 */
import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import { Image } from 'expo-image';
import { useEffect, useState } from 'react';
import { TextInput, View } from 'react-native';
import { formatUnits } from 'viem';

import { Button } from '@/components/Button';
import { Icon } from '@/components/Icon';
import { DotMatrix } from '@/components/Loaders';
import { Seal } from '@/components/Sealing';
import { SlideToConfirm } from '@/components/Slide';
import { T } from '@/components/T';
import { Tray } from '@/components/Tray';
import { MONEY_SEND_LIVE } from '@/data/flags';
import { coinLogo } from '@/data/mock';
import { networkNamed } from '@/data/networks';
import { BIO_NAME } from '@/data/platform';
import { coinFamily } from '@/money/history';
import { useMoney } from '@/money/MoneyProvider';
import type { ClaimInfo, SecurePlan } from '@/money/spend';
import { confirmWithBiometrics } from '@/security/biometrics';
import { useSession } from '@/session';
import { font, usePalette } from '@/theme';

type Step = 'paste' | 'reading' | 'show' | 'checking' | 'review' | 'claiming' | 'checked' | 'done';

/** A token amount, two decimals, cut down; dust shows as <0.01. */
function two(v: bigint, decimals: number): string {
  if (v > 0n && v * 100n < 10n ** BigInt(decimals)) return '<0.01';
  const [whole, frac = ''] = formatUnits(v, decimals).split('.');
  const cut = frac.slice(0, 2).replace(/0+$/, '');
  return cut ? `${whole}.${cut}` : whole;
}

export function ClaimFlow({ onClose }: { onClose: () => void }) {
  const p = usePalette();
  const { prefs } = useSession();
  const { readClaim, planClaim, claim } = useMoney();
  const [step, setStep] = useState<Step>('paste');
  const [text, setText] = useState('');
  const [info, setInfo] = useState<ClaimInfo | null>(null);
  const [plan, setPlan] = useState<SecurePlan | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [denied, setDenied] = useState(0);

  useEffect(() => {
    if (step !== 'reading' || !readClaim) return;
    let live = true;
    readClaim(text).then(
      (got) => {
        if (!live) return;
        setInfo(got);
        setStep('show');
      },
      (e) => {
        if (!live) return;
        setProblem(e instanceof Error ? e.message : String(e));
        setStep('paste');
      },
    );
    return () => {
      live = false;
    };
  }, [step]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (step !== 'checking' || !info || !planClaim) return;
    let live = true;
    planClaim(info).then(
      (made) => {
        if (!live) return;
        setPlan(made);
        setProblem(made.dryRun.ok ? null : (made.dryRun.detail ?? 'The network says this would fail.'));
        setStep('review');
      },
      (e) => {
        if (!live) return;
        setProblem(e instanceof Error ? e.message : String(e));
        setStep('show');
      },
    );
    return () => {
      live = false;
    };
  }, [step]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (step !== 'claiming' || !plan || !claim) return;
    let live = true;
    claim(plan).then(
      () => {
        if (!live) return;
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        setStep('done');
      },
      (e) => {
        if (!live) return;
        setProblem(e instanceof Error ? e.message : String(e));
        setStep('review');
      },
    );
    return () => {
      live = false;
    };
  }, [step]); // eslint-disable-line react-hooks/exhaustive-deps

  if (step === 'paste' || step === 'reading') {
    const reading = step === 'reading';
    return (
      <Tray title="Claim a link" stepKey="paste" onClose={onClose} locked={reading}>
        <View style={{ paddingTop: 14, gap: 14 }}>
          <T size={14} tone="soft">
            Paste a Gloam claim link someone sent you. The money moves into your private balance.
          </T>
          <View style={{ minHeight: 52, borderRadius: 18, backgroundColor: p.surface, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, gap: 10 }}>
            <TextInput
              value={text}
              editable={!reading}
              onChangeText={(v) => {
                setText(v);
                setProblem(null);
              }}
              placeholder="gloam.trade/c#…"
              placeholderTextColor={p.textFaint}
              autoCapitalize="none"
              autoCorrect={false}
              style={{ flex: 1, fontFamily: font.regular, fontSize: 16, color: p.text, paddingVertical: 14 }}
            />
          </View>
          {problem ? (
            <T size={14} tone="danger">
              {problem}
            </T>
          ) : null}
          {reading ? (
            <View style={{ alignItems: 'center', gap: 8, paddingVertical: 6 }}>
              <DotMatrix size={40} />
              <T size={14} tone="soft">
                Checking the link
              </T>
            </View>
          ) : (
            <View style={{ flexDirection: 'row', gap: 10 }}>
              <Button
                label="Paste"
                kind="secondary"
                icon="copy"
                flex
                onPress={async () => {
                  const got = await Clipboard.getStringAsync().catch(() => '');
                  if (got) {
                    setText(got);
                    setProblem(null);
                  }
                }}
              />
              <Button
                label="Next"
                kind={text.trim() ? 'primary' : 'secondary'}
                flex
                onPress={() => {
                  if (!text.trim()) return;
                  setProblem(null);
                  setStep('reading');
                }}
              />
            </View>
          )}
        </View>
      </Tray>
    );
  }

  if (!info) return null;
  const sym = info.token?.symbol ?? 'tokens';
  const amountText = info.token ? `${two(info.amountWei, info.token.decimals)} ${sym}` : 'A payment';
  const fam = info.token ? coinFamily(info.token.symbol) : undefined;
  const logo = fam ? coinLogo[fam] : undefined;

  const header = (
    <View style={{ alignItems: 'center', paddingTop: 18, gap: 8 }}>
      <T size={40} weight="light">
        {amountText}
      </T>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        {logo ? <Image source={logo} style={{ width: 20, height: 20, borderRadius: 10 }} /> : null}
        <Image source={networkNamed(info.net.name).logo} style={{ width: 20, height: 20, borderRadius: 6 }} />
        <T size={14} tone="soft">
          On {info.net.name}
        </T>
      </View>
      {info.note ? (
        <T size={14} tone="soft" style={{ textAlign: 'center' }}>
          {`"${info.note}"`}
        </T>
      ) : null}
    </View>
  );

  if (step === 'show' || step === 'checking') {
    const blocked = info.state !== 'ready';
    return (
      <Tray title="Claim a link" stepKey="show" onClose={onClose} onBack={step === 'checking' ? undefined : () => setStep('paste')} locked={step === 'checking'}>
        {header}
        {info.state === 'claimed' ? (
          <T size={14} tone="danger" style={{ textAlign: 'center', marginTop: 14 }}>
            This link was already claimed, so there is nothing left in it.
          </T>
        ) : info.state === 'pending' ? (
          <T size={14} tone="soft" style={{ textAlign: 'center', marginTop: 14 }}>
            {"This payment hasn't landed yet. Try again in a minute."}
          </T>
        ) : problem ? (
          <T size={14} tone="danger" style={{ textAlign: 'center', marginTop: 14 }}>
            {problem}
          </T>
        ) : null}
        <View style={{ marginTop: 20 }}>
          {step === 'checking' ? (
            <View style={{ alignItems: 'center', gap: 8, paddingVertical: 6 }}>
              <DotMatrix size={40} />
              <T size={14} tone="soft">
                Sealing it on your phone
              </T>
            </View>
          ) : blocked ? (
            <Button label={info.state === 'pending' ? 'Check again' : 'Done'} kind="secondary" onPress={() => (info.state === 'pending' ? setStep('reading') : onClose())} />
          ) : (
            <Button
              label="Claim"
              onPress={() => {
                setProblem(null);
                setStep('checking');
              }}
            />
          )}
        </View>
      </Tray>
    );
  }

  if ((step === 'review' || step === 'claiming') && plan) {
    return (
      <Tray title="Review" stepKey="review" onClose={onClose} onBack={step === 'claiming' ? undefined : () => setStep('show')} locked={step === 'claiming'}>
        {header}
        <View style={{ marginTop: 18, borderRadius: 20, backgroundColor: p.surface, paddingHorizontal: 16 }}>
          <Line label="Fee" value="Free" />
          <Line label="Checked" value={plan.dryRun.ok ? `Goes through on ${info.net.name}` : 'Would fail'} last />
        </View>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, justifyContent: 'center', marginVertical: 14 }}>
          <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: p.seal }} />
          <T size={14} tone="seal">
            It moves to a note only you can spend.
          </T>
        </View>
        {problem ? (
          <T size={14} tone="danger" style={{ textAlign: 'center', marginBottom: 10 }}>
            {problem}
          </T>
        ) : denied > 0 ? (
          <T size={14} tone="danger" style={{ textAlign: 'center', marginBottom: 10 }}>
            {`${BIO_NAME} didn't match. Slide again to try once more.`}
          </T>
        ) : null}
        {step === 'claiming' ? (
          <View style={{ alignItems: 'center', gap: 8, paddingVertical: 8 }}>
            <DotMatrix size={40} />
            <T size={14} tone="soft">
              Claiming privately
            </T>
          </View>
        ) : plan.dryRun.ok ? (
          <SlideToConfirm
            key={denied}
            label="Slide to claim"
            onDone={async () => {
              if (prefs.faceId && !(await confirmWithBiometrics('Confirm this claim'))) {
                setDenied((d) => d + 1);
                return;
              }
              setProblem(null);
              setStep(MONEY_SEND_LIVE ? 'claiming' : 'checked');
            }}
          />
        ) : (
          <Button label="Back" kind="secondary" onPress={() => setStep('show')} />
        )}
      </Tray>
    );
  }

  if (step === 'checked') {
    return (
      <Tray title="" stepKey="checked" onClose={onClose}>
        <View style={{ alignItems: 'center', paddingTop: 18, gap: 10 }}>
          <View style={{ width: 64, height: 64, borderRadius: 32, backgroundColor: p.surface, alignItems: 'center', justifyContent: 'center' }}>
            <Icon name="check" size={28} color={p.text} />
          </View>
          <T size={20} weight="bold">
            Checked, not sent
          </T>
          <T size={14} tone="soft" style={{ textAlign: 'center', paddingHorizontal: 12 }}>
            {`The proof was made on this phone and ${info.net.name} accepted it in a dry run. Sending is off in this build, so the link still holds the money.`}
          </T>
        </View>
        <View style={{ marginTop: 18 }}>
          <Button label="Done" onPress={onClose} />
        </View>
      </Tray>
    );
  }

  return (
    <Tray title="" stepKey="done" onClose={onClose}>
      <View style={{ alignItems: 'center', paddingTop: 18, gap: 12 }}>
        <Seal done size={76} />
        <T size={20} weight="bold">
          Claimed
        </T>
        <T size={14} tone="soft">
          {`${amountText} is in your private balance.`}
        </T>
      </View>
      <View style={{ marginTop: 18 }}>
        <Button label="Done" onPress={onClose} />
      </View>
    </Tray>
  );
}

function Line({ label, value, last }: { label: string; value: string; last?: boolean }) {
  const p = usePalette();
  return (
    <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 12, paddingVertical: 14, borderBottomWidth: last ? 0 : 1, borderBottomColor: p.line }}>
      <T size={14} tone="soft">
        {label}
      </T>
      <T size={14} style={{ flexShrink: 1, textAlign: 'right' }}>
        {value}
      </T>
    </View>
  );
}
