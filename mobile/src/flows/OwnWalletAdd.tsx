/**
 * Adding money privately from the Gloam wallet, with real money on: pick what
 * the wallet holds, an amount, then the phone checks everything with the network
 * (the note and its proof are made on the phone, the approval and deposit are
 * simulated) before showing what it will cost. Sending happens only with
 * MONEY_SEND_LIVE on; otherwise the flow ends saying it checked out and nothing
 * left the wallet.
 */
import * as Haptics from 'expo-haptics';
import { Image } from 'expo-image';
import { useEffect, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { parseUnits, type Address } from 'viem';

import { Button } from '@/components/Button';
import { Icon } from '@/components/Icon';
import { Keypad, nextAmount, placesFor, TypedAmount, typedOf } from '@/components/Keypad';
import { DotMatrix, Orbit } from '@/components/Loaders';
import { Press } from '@/components/Press';
import { Seal } from '@/components/Sealing';
import { SlideToConfirm } from '@/components/Slide';
import { T } from '@/components/T';
import { Tray } from '@/components/Tray';
import { MONEY_SEND_LIVE } from '@/data/flags';
import { BIO_NAME } from '@/data/platform';
import { networkNamed } from '@/data/networks';
import { NATIVE_GAS_FLOOR, readWalletHoldings, units, type DepositPlan, type WalletHolding } from '@/money/deposit';
import { useMoney } from '@/money/MoneyProvider';
import { tokenLogo } from '@/money/tokenLogo';
import { confirmWithBiometrics } from '@/security/biometrics';
import { useSession } from '@/session';
import { usePalette } from '@/theme';

type Step = 'pick' | 'amount' | 'checking' | 'review' | 'sending' | 'done' | 'checked';

/** Decimals a holding can be typed to: cents for the network's stablecoins, more for a coin like ETH. */
function placesOf(h: WalletHolding): number {
  return placesFor(h.token.decimals, h.net.stables.some((s) => s.address.toLowerCase() === h.token.address.toLowerCase()));
}


export function OwnWalletAdd({ onClose, onBack, start }: { onClose: () => void; onBack: () => void; start?: { chainId: number; token: string } }) {
  const p = usePalette();
  const money = useMoney();
  const { prefs } = useSession();
  const [step, setStep] = useState<Step>('pick');
  const [list, setList] = useState<WalletHolding[] | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [pick, setPick] = useState<WalletHolding | null>(null);
  const [typed, setTyped] = useState('0');
  const [shake, setShake] = useState(0);
  const [plan, setPlan] = useState<DepositPlan | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [denied, setDenied] = useState(0);
  const { planAdd, sendAdd } = money;

  // What the wallet holds, read once when the flow opens.
  useEffect(() => {
    if (!money.depositAddress) return;
    let live = true;
    readWalletHoldings(money.depositAddress as Address).then(
      (l) => {
        if (!live) return;
        const sorted = l.sort((a, b) => a.net.name.localeCompare(b.net.name));
        setList(sorted);
        // After a bridge lands: open on the coin it landed as, with all of it typed in.
        const h = start && sorted.find((x) => x.net.chainId === start.chainId && x.token.address.toLowerCase() === start.token.toLowerCase());
        if (h) {
          setPick(h);
          setTyped(typedOf(h.balance, h.token.decimals, placesOf(h)));
          setStep('amount');
        }
      },
      (e) => live && setReadError(e instanceof Error ? e.message : String(e)),
    );
    return () => {
      live = false;
    };
  }, [money.depositAddress, start]);

  // Both functions are rebuilt on every balance refresh (the Face ID prompt alone causes one), so the
  // effects below follow whether they exist, not which copy: a deposit goes out once per slide.
  const canPlan = Boolean(planAdd);
  const canSend = Boolean(sendAdd);

  // Planning makes the note and its proof and simulates the calls: it runs once per "Next".
  useEffect(() => {
    if (step !== 'checking' || !pick || !planAdd) return;
    let live = true;
    const amount = parseUnits(typed, pick.token.decimals);
    planAdd(pick.net.chainId, pick.token.symbol, amount).then(
      (made) => {
        if (!live) return;
        setPlan(made);
        setProblem(made.simulation.ok ? null : (made.simulation.detail ?? 'The network says this deposit would fail.'));
        setStep('review');
      },
      (e) => {
        if (!live) return;
        setProblem(e instanceof Error ? e.message : String(e));
        setStep('amount');
      },
    );
    return () => {
      live = false;
    };
  }, [step, canPlan]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (step !== 'sending' || !plan || !sendAdd) return;
    let live = true;
    sendAdd(plan).then(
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
  }, [step, canSend]); // eslint-disable-line react-hooks/exhaustive-deps

  if (step === 'pick') {
    return (
      <Tray title="From your Gloam wallet" stepKey="pick" onClose={onClose} onBack={onBack}>
        <T size={14} tone="soft" style={{ marginTop: 6 }}>
          Make money that sits in your Gloam wallet private.
        </T>
        {!list && !readError ? (
          <View style={{ alignItems: 'center', paddingVertical: 28 }}>
            <Orbit size={36} />
          </View>
        ) : readError ? (
          <T size={14} tone="danger" announce style={{ marginTop: 16 }}>
            {"Couldn't read your wallet. Check your connection and try again."}
          </T>
        ) : list!.length === 0 ? (
          <View style={{ marginTop: 16, padding: 16, borderRadius: 18, backgroundColor: p.surface, gap: 4 }}>
            <T size={16} weight="medium">
              Nothing to add yet
            </T>
            <T size={14} tone="soft">
              Send USDC or another listed coin to your Gloam wallet first, then come back here.
            </T>
          </View>
        ) : (
          <ScrollView style={{ maxHeight: 380, marginTop: 10 }} showsVerticalScrollIndicator={false}>
            {list!.map((h, i) => {
              const logo = tokenLogo(h.token.symbol);
              return (
                <Press
                  key={`${h.net.chainId}:${h.token.address}`}
                  haptic="select"
                  onPress={() => {
                    setPick(h);
                    setTyped('0');
                    setProblem(null);
                    setStep('amount');
                  }}
                  style={{ flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 12, borderTopWidth: i === 0 ? 0 : 1, borderTopColor: p.line }}>
                  <View>
                    {logo ? <Image source={logo} style={{ width: 34, height: 34, borderRadius: 17 }} /> : <View style={{ width: 34, height: 34, borderRadius: 17, backgroundColor: p.surface }} />}
                    <Image source={networkNamed(h.net.name).logo} style={{ position: 'absolute', right: -4, bottom: -4, width: 16, height: 16, borderRadius: 5, borderWidth: 1.5, borderColor: p.bg }} />
                  </View>
                  <View style={{ flex: 1 }}>
                    <T size={16}>{h.token.symbol}</T>
                    <T size={14} tone="soft">
                      On {h.net.name}
                    </T>
                  </View>
                  <T size={14} tone="soft">
                    {units(h.balance, h.token.decimals)}
                  </T>
                  <Icon name="chevron" size={16} color={p.textFaint} />
                </Press>
              );
            })}
          </ScrollView>
        )}
      </Tray>
    );
  }

  if (!pick) return null;
  const amount = (() => {
    try {
      return parseUnits(typed, pick.token.decimals);
    } catch {
      return 0n;
    }
  })();
  const spendable = pick.token.native ? (pick.balance > NATIVE_GAS_FLOOR ? pick.balance - NATIVE_GAS_FLOOR : 0n) : pick.balance;
  const over = amount > spendable;
  const places = placesOf(pick);

  if (step === 'amount' || step === 'checking') {
    return (
      <Tray title={`Add ${pick.token.symbol}`} stepKey="amount" onClose={onClose} onBack={() => setStep('pick')} locked={step === 'checking'}>
        <View style={{ paddingTop: 18 }}>
          <TypedAmount value={typed} shakeKey={shake} prefix={places === 2 ? '$' : ''} />
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10, marginTop: 6 }}>
            <T size={14} tone={over ? 'danger' : 'faint'}>
              {over ? 'More than your wallet holds' : `${units(spendable, pick.token.decimals)} ${pick.token.symbol} on ${pick.net.name}`}
            </T>
            <Press haptic="select" onPress={() => setTyped(typedOf(spendable, pick.token.decimals, places))} style={{ paddingHorizontal: 10, height: 28, borderRadius: 14, justifyContent: 'center', backgroundColor: p.surface }}>
              <T size={12} weight="medium">
                Max
              </T>
            </Press>
          </View>
          {problem ? (
            <T size={14} tone="danger" announce style={{ textAlign: 'center', marginTop: 8 }}>
              {problem}
            </T>
          ) : null}
          <Keypad
            onKey={(k) => {
              const n = nextAmount(typed, k, places);
              if (n === null) {
                Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
                setShake((s) => s + 1);
              } else {
                setTyped(n);
                setProblem(null);
              }
            }}
          />
          <View style={{ marginTop: 10 }}>
            {step === 'checking' ? (
              <View style={{ alignItems: 'center', gap: 8, paddingVertical: 6 }}>
                <DotMatrix size={40} />
                <T size={14} tone="soft">
                  Checking with {pick.net.name}
                </T>
              </View>
            ) : (
              <Button
                label="Next"
                kind={amount > 0n && !over ? 'primary' : 'secondary'}
                onPress={() => {
                  if (amount <= 0n || over) {
                    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
                    setShake((s) => s + 1);
                    return;
                  }
                  if (!planAdd) {
                    setProblem("Adding needs your private balance, and it isn't open on this phone yet.");
                    return;
                  }
                  setProblem(null);
                  setStep('checking');
                }}
              />
            )}
          </View>
        </View>
      </Tray>
    );
  }

  if ((step === 'review' || step === 'sending') && plan) {
    const r = plan.fee.route;
    const fee =
      r.kind === 'stablecoin'
        ? 'Paid in a USD stablecoin'
        : r.kind === 'sponsored'
          ? 'Covered by Gloam'
          : r.kind === 'none'
            ? `Needs a little ${plan.fee.coin}`
            : plan.fee.cost !== null
              ? `Up to ${units(plan.fee.cost, 18)} ${plan.fee.coin}`
              : 'Set by the network';
    const approvals = plan.calls.filter((c) => c.kind === 'approve').length;
    return (
      <Tray title="Add privately" stepKey="review" onClose={onClose} onBack={() => setStep('amount')} locked={step === 'sending'}>
        <View style={{ alignItems: 'center', paddingTop: 14, gap: 4 }}>
          <T size={44} weight="light">
            {units(plan.amountWei, plan.token.decimals)}
          </T>
          <T size={14} tone="soft">
            {plan.token.symbol} on {plan.net.name}
          </T>
        </View>
        <View style={{ marginTop: 18, borderRadius: 20, backgroundColor: p.surface, paddingHorizontal: 16 }}>
          <Line label="Gloam fee" value="Free" />
          <Line label="Network fee" value={fee} />
          <Line label="Steps" value={approvals ? `${approvals === 2 ? 'Two approvals' : 'An approval'}, then the deposit` : 'One deposit'} />
          <Line label="Checked" value={plan.simulation.ok ? `Goes through on ${plan.net.name}` : 'Would fail'} last />
        </View>
        <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8, justifyContent: 'center', marginVertical: 14, paddingHorizontal: 4 }}>
          <View style={{ width: 6, height: 6, borderRadius: 3, marginTop: 7, backgroundColor: p.seal }} />
          <T size={14} tone="seal" style={{ flexShrink: 1 }}>
            The deposit is public. Where it goes after is not.
          </T>
        </View>
        {problem ? (
          <T size={14} tone="danger" announce style={{ textAlign: 'center', marginBottom: 10 }}>
            {problem}
          </T>
        ) : denied > 0 ? (
          <T size={14} tone="danger" announce key={denied} style={{ textAlign: 'center', marginBottom: 10 }}>
            {`Not confirmed with ${BIO_NAME}. Slide again to try.`}
          </T>
        ) : null}
        {step === 'sending' ? (
          <View style={{ alignItems: 'center', gap: 8, paddingVertical: 8 }}>
            <DotMatrix size={40} />
            <T size={14} tone="soft">
              Making it private
            </T>
          </View>
        ) : plan.simulation.ok && r.kind !== 'none' ? (
          <SlideToConfirm
            key={denied}
            label="Slide to add privately"
            onDone={async () => {
              if (prefs.faceId && !(await confirmWithBiometrics('Confirm this deposit'))) {
                setDenied((d) => d + 1);
                return;
              }
              setProblem(null);
              setStep(MONEY_SEND_LIVE ? 'sending' : 'checked');
            }}
          />
        ) : (
          <Button label="Back" kind="secondary" onPress={() => setStep('amount')} />
        )}
      </Tray>
    );
  }

  if (step === 'checked' && plan) {
    return (
      <Tray bare stepKey="checked" onClose={onClose}>
        <View style={{ alignItems: 'center', paddingTop: 18, gap: 10 }}>
          <View style={{ width: 64, height: 64, borderRadius: 32, backgroundColor: p.surface, alignItems: 'center', justifyContent: 'center' }}>
            <Icon name="check" size={28} color={p.text} />
          </View>
          <T size={20} weight="bold">
            Checked, not sent
          </T>
          <T size={14} tone="soft" style={{ textAlign: 'center', paddingHorizontal: 12 }}>
            {`The proof was made on this phone and ${plan.net.name} accepted the deposit in a dry run. Sending is off in this build, so nothing left your wallet.`}
          </T>
        </View>
        <View style={{ marginTop: 18 }}>
          <Button label="Done" onPress={onClose} />
        </View>
      </Tray>
    );
  }

  if (step === 'done' && plan) {
    return (
      <Tray bare stepKey="done" onClose={onClose}>
        <View style={{ alignItems: 'center', paddingTop: 18, gap: 12 }}>
          <Seal done size={76} />
          <T size={20} weight="bold">
            {"It's private now"}
          </T>
          <T size={14} tone="soft">
            {`${units(plan.amountWei, plan.token.decimals)} ${plan.token.symbol} is in your private balance.`}
          </T>
        </View>
        <View style={{ marginTop: 18 }}>
          <Button label="Done" onPress={onClose} />
        </View>
      </Tray>
    );
  }

  return null;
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
