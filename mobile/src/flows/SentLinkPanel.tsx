/**
 * On the receipt of a claim link this phone sent (real money): the link again,
 * whether anyone claimed it, and taking it back while nobody has. Taking back
 * moves the whole payment to a fresh note only this account knows; sending it
 * happens only with MONEY_SEND_LIVE on.
 */
import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import { useEffect, useState } from 'react';
import { Share, View } from 'react-native';

import { Button } from '@/components/Button';
import { Icon } from '@/components/Icon';
import { DotMatrix } from '@/components/Loaders';
import { SlideToConfirm } from '@/components/Slide';
import { T } from '@/components/T';
import { MONEY_SEND_LIVE } from '@/data/flags';
import { BIO_NAME } from '@/data/platform';
import { useMoney } from '@/money/MoneyProvider';
import type { SecurePlan, SentLink } from '@/money/spend';
import { confirmWithBiometrics } from '@/security/biometrics';
import { useSession } from '@/session';
import { usePalette } from '@/theme';

type Step = 'idle' | 'checking' | 'confirm' | 'taking' | 'checked' | 'done';

const STATE_TEXT: Record<SentLink['state'], string> = {
  open: 'Not claimed yet',
  claimed: 'Claimed',
  taken: 'You took it back',
  pending: 'On its way',
};

export function SentLinkPanel({ moveId, onBusy }: { moveId: string; onBusy?: (busy: boolean) => void }) {
  const p = usePalette();
  const { prefs } = useSession();
  const { sentLink, planTakeBack, claim } = useMoney();
  const [link, setLink] = useState<SentLink | null>(null);
  const [step, setStep] = useState<Step>('idle');
  const [plan, setPlan] = useState<SecurePlan | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [denied, setDenied] = useState(0);

  useEffect(() => {
    if (!sentLink) return;
    let live = true;
    sentLink(moveId).then((l) => live && setLink(l), () => undefined);
    return () => {
      live = false;
    };
  }, [moveId, sentLink]);

  useEffect(() => {
    if (step !== 'checking' || !link || !planTakeBack) return;
    let live = true;
    planTakeBack(link).then(
      (made) => {
        if (!live) return;
        setPlan(made);
        setProblem(made.dryRun.ok ? null : (made.dryRun.detail ?? 'The network says this would fail.'));
        setStep(made.dryRun.ok ? 'confirm' : 'idle');
      },
      (e) => {
        if (!live) return;
        setProblem(e instanceof Error ? e.message : String(e));
        setStep('idle');
      },
    );
    return () => {
      live = false;
    };
  }, [step]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (step !== 'taking' || !plan || !claim) return;
    let live = true;
    claim(plan).then(
      () => {
        if (!live) return;
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        setLink((l) => (l ? { ...l, state: 'taken' } : l));
        setStep('done');
      },
      (e) => {
        if (!live) return;
        setProblem(e instanceof Error ? e.message : String(e));
        setStep('confirm');
      },
    );
    return () => {
      live = false;
    };
  }, [step]); // eslint-disable-line react-hooks/exhaustive-deps

  const busy = step === 'checking' || step === 'taking';
  // The receipt tray stays shut while it works: closed midway, the result would be lost and a second try could follow.
  useEffect(() => onBusy?.(busy), [busy]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!link) return null;

  return (
    <View style={{ marginTop: 16, gap: 10 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 12, paddingHorizontal: 14, borderRadius: 16, backgroundColor: p.surface }}>
        <Icon name="link" size={18} color={p.textSoft} />
        <T size={14} tone="soft" numberOfLines={1} style={{ flex: 1 }}>
          {link.url.replace(/^https:\/\//, '')}
        </T>
        <T size={12} weight="medium" tone={link.state === 'open' ? 'seal' : 'soft'}>
          {STATE_TEXT[link.state]}
        </T>
      </View>
      {link.state === 'open' || link.state === 'pending' ? (
        <View style={{ flexDirection: 'row', gap: 10 }}>
          <Button
            label={copied ? 'Copied' : 'Copy'}
            kind="secondary"
            icon={copied ? 'check' : 'copy'}
            flex
            onPress={async () => {
              await Clipboard.setStringAsync(link.url);
              Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
              setCopied(true);
            }}
          />
          <Button label="Share" icon="share" kind="secondary" flex onPress={() => Share.share({ message: link.url }).catch(() => {})} />
        </View>
      ) : null}
      {problem ? (
        <T size={14} tone="danger" announce style={{ textAlign: 'center' }}>
          {problem}
        </T>
      ) : denied > 0 ? (
        <T size={14} tone="danger" announce key={denied} style={{ textAlign: 'center' }}>
          {`Not confirmed with ${BIO_NAME}. Slide again to try.`}
        </T>
      ) : null}
      {busy ? (
        <View style={{ alignItems: 'center', gap: 8, paddingVertical: 6 }}>
          <DotMatrix size={36} />
          <T size={14} tone="soft">
            {step === 'checking' ? 'Sealing it on your phone' : 'Taking it back privately'}
          </T>
        </View>
      ) : step === 'confirm' ? (
        <SlideToConfirm
          key={denied}
          label="Slide to take it back"
          onDone={async () => {
            if (prefs.faceId && !(await confirmWithBiometrics('Take back this link'))) {
              setDenied((d) => d + 1);
              return;
            }
            setProblem(null);
            setStep(MONEY_SEND_LIVE ? 'taking' : 'checked');
          }}
        />
      ) : step === 'checked' ? (
        <T size={14} tone="soft" style={{ textAlign: 'center' }}>
          {`Checked, not sent: ${link.net.name} accepted taking it back in a dry run. Sending is off in this build, so the link still holds the money.`}
        </T>
      ) : step === 'done' ? (
        <T size={14} tone="seal" style={{ textAlign: 'center' }}>
          {"It's back in your private balance. The link holds nothing now."}
        </T>
      ) : link.state === 'open' ? (
        <Button
          label="Take back"
          kind="secondary"
          icon="back"
          onPress={() => {
            setProblem(null);
            setStep('checking');
          }}
        />
      ) : null}
    </View>
  );
}
