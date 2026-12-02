/**
 * Claiming a @name with real money on (web Names card, lib/nameClaimRun): paid
 * from a private GLOAM balance on Robinhood Chain through the Gloam relay, so
 * nobody can see which wallet bought it. The name pays this account's Gloam
 * address; the wallet holds it.
 *
 * The check follows the name as it is typed (free, not blocked, the price for the
 * years). With too little private GLOAM it offers a swap into GLOAM. "Next" proves
 * the claim on this phone and dry-runs the registrar's call before the review.
 * Sending happens only with MONEY_SEND_LIVE on.
 */
import * as Haptics from 'expo-haptics';
import { useEffect, useState } from 'react';
import { TextInput, View } from 'react-native';
import { formatUnits } from 'viem';

import { Button } from '@/components/Button';
import { Icon } from '@/components/Icon';
import { DotMatrix } from '@/components/Loaders';
import { Seal } from '@/components/Sealing';
import { Segmented } from '@/components/Segmented';
import { SlideToConfirm } from '@/components/Slide';
import { T } from '@/components/T';
import { Tray } from '@/components/Tray';
import { MONEY_SEND_LIVE } from '@/data/flags';
import { BIO_NAME } from '@/data/platform';
import { useMoney } from '@/money/MoneyProvider';
import { NAME_CLAIM_CHAIN_ID, cleanName, type NamePlan, type NameQuote, type NameResult } from '@/money/nameClaim';
import { feePercent } from '@/money/spend';
import { confirmWithBiometrics } from '@/security/biometrics';
import { useSession } from '@/session';
import { font, usePalette } from '@/theme';

type Step = 'pick' | 'checking' | 'review' | 'claiming' | 'checked' | 'done';
type Years = '1' | '2' | '5';

/** A token amount, two decimals, cut down; dust shows as <0.01. */
function two(v: bigint, decimals: number): string {
  if (v > 0n && v * 100n < 10n ** BigInt(decimals)) return '<0.01';
  const [whole, frac = ''] = formatUnits(v, decimals).split('.');
  const cut = frac.slice(0, 2).replace(/0+$/, '');
  return cut ? `${whole}.${cut}` : whole;
}

export function NameFlow({ onClose, onSwap }: { onClose: () => void; onSwap?: () => void }) {
  const p = usePalette();
  const { prefs, hidden } = useSession();
  const { quoteName, planName, claimName, pots } = useMoney();
  const [step, setStep] = useState<Step>('pick');
  const [typed, setTyped] = useState('');
  // What the field starts with when it mounts again (back from review). Set only on leaving, never while typing: RN syncs a changing defaultValue like a value.
  const [seed, setSeed] = useState('');
  const [years, setYears] = useState<Years>('1');
  const [got, setGot] = useState<{ key: string; quote: NameQuote | null; problem: string | null } | null>(null);
  const [gloamWei, setGloamWei] = useState<{ total: bigint; largest: bigint } | null>(null);
  const [plan, setPlan] = useState<NamePlan | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [result, setResult] = useState<NameResult | null>(null);
  const [denied, setDenied] = useState(0);

  // Spaces are left out of the name. The field is uncontrolled so fast typing never drops a letter.
  const name = cleanName(typed.replace(/\s/g, ''));
  const key = name.length >= 3 ? `${name}:${years}` : null;
  const answer = got && got.key === key ? got : null;
  const quote = answer?.quote ?? null;
  const checking = Boolean(key) && !answer;

  // What private GLOAM there is on Robinhood Chain, read once.
  useEffect(() => {
    if (!pots) return;
    let live = true;
    pots().then(
      (list) => {
        const g = list.find((x) => x.net.chainId === NAME_CLAIM_CHAIN_ID && x.token.symbol === 'GLOAM');
        if (live) setGloamWei({ total: g?.totalWei ?? 0n, largest: g?.largestWei ?? 0n });
      },
      () => live && setGloamWei({ total: 0n, largest: 0n }),
    );
    return () => {
      live = false;
    };
  }, [pots]);

  // The check follows the name, a moment after typing stops.
  useEffect(() => {
    if (step !== 'pick' || !quoteName || !key) return;
    let live = true;
    const t = setTimeout(() => {
      quoteName(name, Number(years)).then(
        (q) => live && setGot({ key, quote: q, problem: null }),
        (e) => live && setGot({ key, quote: null, problem: e instanceof Error ? e.message : String(e) }),
      );
    }, 450);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [key, step]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (step !== 'checking' || !quote || !planName) return;
    let live = true;
    planName(quote).then(
      (made) => {
        if (!live) return;
        setPlan(made);
        setProblem(made.dryRun.ok ? null : (made.dryRun.detail ?? 'The network says this would fail.'));
        setStep('review');
      },
      (e) => {
        if (!live) return;
        setProblem(e instanceof Error ? e.message : String(e));
        setStep('pick');
      },
    );
    return () => {
      live = false;
    };
  }, [step]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (step !== 'claiming' || !plan || !claimName) return;
    let live = true;
    claimName(plan).then(
      (r) => {
        if (!live) return;
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        setResult(r);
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

  if (step === 'pick') {
    const short = quote && gloamWei ? quote.noteWei > gloamWei.largest : false;
    const ready = Boolean(quote) && !short && Boolean(planName);
    const next = () => {
      if (!ready) {
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
        return;
      }
      setProblem(null);
      setSeed(typed);
      setStep('checking');
    };
    return (
      <Tray title="Your @name" stepKey="pick" onClose={onClose}>
        <View style={{ paddingTop: 14, gap: 14 }}>
          <T size={14} tone="soft">
            People pay you at your @name instead of a long address. Paid privately, so nobody sees which wallet bought it.
          </T>
          <View style={{ height: 56, borderRadius: 18, backgroundColor: p.surface, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, gap: 2 }}>
            <T size={20} tone="faint">
              @
            </T>
            <TextInput
              defaultValue={seed}
              onChangeText={(v) => {
                setTyped(v);
                setProblem(null);
              }}
              placeholder="yourname"
              placeholderTextColor={p.textFaint}
              autoCapitalize="none"
              autoCorrect={false}
              spellCheck={false}
              autoComplete="off"
              maxLength={21}
              returnKeyType="next"
              onSubmitEditing={next}
              style={{ flex: 1, fontFamily: font.regular, fontSize: 20, color: p.text, paddingVertical: 12 }}
            />
            {checking ? <DotMatrix size={20} /> : quote ? <Icon name="check" size={18} color={p.seal} /> : null}
          </View>
          <Segmented<Years>
            value={years}
            onChange={setYears}
            options={[
              { value: '1', label: '1 year' },
              { value: '2', label: '2 years' },
              { value: '5', label: '5 years' },
            ]}
          />
          <View style={{ minHeight: 40, justifyContent: 'center' }}>
            {answer?.problem ? (
              <T size={14} tone="danger">
                {answer.problem}
              </T>
            ) : quote ? (
              <T size={14} tone="soft">
                {`@${quote.name} is available. ${two(quote.price, 18)} GLOAM for ${quote.years === 1 ? 'a year' : `${quote.years} years`}, plus the vault's ${feePercent(quote.feeBps)}.`}
              </T>
            ) : name.length > 0 && name.length < 3 ? (
              <T size={14} tone="faint">
                At least 3 letters or numbers.
              </T>
            ) : null}
            {short && quote ? (
              <T size={14} tone="danger" style={{ marginTop: 6 }}>
                {gloamWei && gloamWei.total >= quote.noteWei
                  ? 'Your private GLOAM is split across notes. Swap or move it into one first.'
                  : `You need ${two(quote.noteWei, 18)} private GLOAM on Robinhood Chain${gloamWei && !hidden ? `, and have ${two(gloamWei.total, 18)}` : ''}.${onSwap ? '' : ' Swap into it on gloam.trade, then come back.'}`}
              </T>
            ) : null}
            {problem ? (
              <T size={14} tone="danger" style={{ marginTop: 6 }}>
                {problem}
              </T>
            ) : null}
          </View>
          {short && onSwap ? (
            <Button label="Swap into GLOAM" kind="secondary" icon="exchange" onPress={onSwap} />
          ) : (
            <Button label="Next" kind={ready ? 'primary' : 'secondary'} onPress={next} />
          )}
        </View>
      </Tray>
    );
  }

  if (step === 'checking') {
    return (
      <Tray title="" stepKey="checking" onClose={onClose} locked>
        <View style={{ alignItems: 'center', paddingVertical: 26, gap: 18 }}>
          <DotMatrix size={84} />
          <View style={{ alignItems: 'center', gap: 4 }}>
            <T size={20} weight="bold">
              Sealing the claim
            </T>
            <T size={14} tone="soft">
              On this phone, a few seconds
            </T>
          </View>
        </View>
      </Tray>
    );
  }

  if ((step === 'review' || step === 'claiming') && plan) {
    const q = plan.quote;
    return (
      <Tray title="Review" stepKey="review" onClose={onClose} onBack={step === 'claiming' ? undefined : () => setStep('pick')} locked={step === 'claiming'}>
        <View style={{ alignItems: 'center', paddingTop: 14, gap: 6 }}>
          <T size={36} weight="light">{`@${q.name}`}</T>
          <T size={14} tone="soft">
            {q.years === 1 ? 'Yours for a year' : `Yours for ${q.years} years`}
          </T>
        </View>
        <View style={{ marginTop: 18, borderRadius: 20, backgroundColor: p.surface, paddingHorizontal: 16 }}>
          <Line label="Price" value={`${two(q.price, 18)} GLOAM`} />
          <Line label="Fee" value={`${two(q.noteWei - q.price, 18)} GLOAM (${feePercent(q.feeBps)})`} />
          {plan.mode === 'split' ? <Line label="Network" value={plan.net.name} /> : null}
          <Line label="Checked" value={plan.dryRun.ok ? (plan.mode === 'split' ? 'The first step goes through' : `Goes through on ${plan.net.name}`) : 'Would fail'} last />
        </View>
        {plan.mode === 'split' ? (
          <T size={12} tone="faint" style={{ marginTop: 10, textAlign: 'center', paddingHorizontal: 8 }}>
            This sets the amount aside first, then claims. Two steps, about a minute.
          </T>
        ) : null}
        <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8, justifyContent: 'center', marginVertical: 14, paddingHorizontal: 4 }}>
          <View style={{ width: 6, height: 6, borderRadius: 3, marginTop: 7, backgroundColor: p.seal }} />
          <T size={14} tone="seal" style={{ flexShrink: 1 }}>
            Nobody can see which wallet paid for it.
          </T>
        </View>
        {problem ? (
          <T size={14} tone="danger" style={{ textAlign: 'center', marginBottom: 10 }}>
            {problem}
          </T>
        ) : denied > 0 ? (
          <T size={14} tone="danger" style={{ textAlign: 'center', marginBottom: 10 }}>
            {`Not confirmed with ${BIO_NAME}. Slide again to try.`}
          </T>
        ) : null}
        {step === 'claiming' ? (
          <View style={{ alignItems: 'center', gap: 8, paddingVertical: 8 }}>
            <DotMatrix size={40} />
            <T size={14} tone="soft">
              {plan.mode === 'split' ? 'Setting it aside, then claiming' : `Claiming @${q.name} privately`}
            </T>
          </View>
        ) : plan.dryRun.ok ? (
          <SlideToConfirm
            key={denied}
            label="Slide to claim"
            onDone={async () => {
              if (prefs.faceId && !(await confirmWithBiometrics(`Claim @${q.name}`))) {
                setDenied((d) => d + 1);
                return;
              }
              setProblem(null);
              setStep(MONEY_SEND_LIVE ? 'claiming' : 'checked');
            }}
          />
        ) : (
          <Button label="Back" kind="secondary" onPress={() => setStep('pick')} />
        )}
      </Tray>
    );
  }

  if (step === 'checked' && plan) {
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
            {`The claim was proved on this phone and ${plan.net.name} accepted it in a dry run. Sending is off in this build, so @${plan.quote.name} is not claimed yet.`}
          </T>
        </View>
        <View style={{ marginTop: 18 }}>
          <Button label="Done" onPress={onClose} />
        </View>
      </Tray>
    );
  }

  const claimed = plan?.quote.name ?? name;
  return (
    <Tray title="" stepKey="done" onClose={onClose}>
      <View style={{ alignItems: 'center', paddingTop: 18, gap: 12 }}>
        <Seal done size={76} />
        <T size={20} weight="bold">
          {result?.unsure ? 'Claim sent' : result?.refunded ? 'Claim refunded' : `@${claimed} is yours`}
        </T>
        <T size={14} tone="soft" style={{ textAlign: 'center', paddingHorizontal: 12 }}>
          {result?.unsure
            ? `The claim for @${claimed} landed. Your balance shows how it ended in a moment: the name, or your GLOAM back if it didn't go.`
            : result?.refunded
              ? "The claim didn't go, so your GLOAM came back to your private balance, less 1% in fees."
              : `People can pay you at @${claimed} now.`}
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
