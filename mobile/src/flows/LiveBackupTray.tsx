import * as Haptics from 'expo-haptics';
import { useState } from 'react';
import { View } from 'react-native';

import { Button } from '@/components/Button';
import { DotMatrix } from '@/components/Loaders';
import { Press } from '@/components/Press';
import { SuccessMark } from '@/components/Sealing';
import { T } from '@/components/T';
import { Tray } from '@/components/Tray';
import { PASSKEY_HOME } from '@/data/platform';
import { useMoney } from '@/money/MoneyProvider';
import { PasskeyBackupError } from '@/money/passkey';

type Step = 'choose' | 'signature' | 'working' | 'done';

/** What the tray says about a backup made with the Gloam wallet's signature (web: TURNKEY_CAN_OPEN_TEXT). */
const TURNKEY_CAN_OPEN = "Turnkey makes your wallet's signatures and keeps a record of them, so Turnkey could also open a backup made this way. Only you can open a passkey backup.";

/**
 * The private-balance backup for a real account that has none (money status
 * "nobackup"), as the web does it (lib/embeddedRecovery): a passkey first; the
 * wallet's signature only where this phone can't make a passkey backup, and
 * only after saying Turnkey could open it.
 */
export function LiveBackupTray({ onClose }: { onClose: () => void }) {
  const money = useMoney();
  const [step, setStep] = useState<Step>(money.passkeyBackup ? 'choose' : 'signature');
  const [mode, setMode] = useState<'create' | 'use' | 'signature'>('create');
  const [error, setError] = useState<string | null>(null);

  const run = async (m: 'create' | 'use' | 'signature') => {
    const go = m === 'signature' ? money.backUpWithSignature : money.backUpWithPasskey;
    if (!go) return;
    setMode(m);
    setError(null);
    setStep('working');
    try {
      await (m === 'signature' ? money.backUpWithSignature!() : money.backUpWithPasskey!(m));
      setStep('done');
    } catch (e) {
      const kind = e instanceof PasskeyBackupError ? e.kind : 'failed';
      if (kind === 'cancelled') {
        setStep(m === 'signature' ? 'signature' : 'choose');
        return;
      }
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
      setError(e instanceof Error ? e.message : "The backup didn't finish. Try again.");
      // This phone can't make a passkey backup after all: the wallet's signature is the other way.
      setStep(kind === 'unsupported' && m === 'create' ? 'signature' : m === 'signature' ? 'signature' : 'choose');
    }
  };

  if (step === 'working') {
    return (
      <Tray title="" stepKey="working" onClose={onClose} locked>
        <View style={{ alignItems: 'center', paddingVertical: 26, gap: 18 }}>
          <DotMatrix size={84} />
          <T size={20} weight="bold">
            {mode === 'use' ? 'Opening your backup' : 'Sealing your backup'}
          </T>
        </View>
      </Tray>
    );
  }

  if (step === 'done') {
    return (
      <Tray bare stepKey="done" onClose={onClose}>
        <View style={{ alignItems: 'center', paddingVertical: 22, gap: 16 }}>
          <SuccessMark haptic />
          <View style={{ alignItems: 'center', gap: 4 }}>
            <T size={20} weight="bold">
              {mode === 'use' ? 'Your balance is back' : "You're backed up"}
            </T>
            <T size={14} tone="soft" style={{ textAlign: 'center' }}>
              {mode === 'signature' ? 'Signing in to Gloam brings it back' : 'Your passkey brings it back, here or on gloam.trade'}
            </T>
          </View>
        </View>
        <Button label="Done" onPress={onClose} />
      </Tray>
    );
  }

  if (step === 'signature') {
    return (
      <Tray title="Back up your balance" stepKey="signature" onClose={onClose} onBack={money.passkeyBackup ? () => setStep('choose') : undefined}>
        <View style={{ paddingTop: 10, gap: 14 }}>
          <T size={15} tone="soft">
            {money.passkeyBackup ? 'Your Gloam wallet can sign a backup key instead of a passkey.' : "This phone can't make a passkey backup. Your Gloam wallet can sign a backup key instead."}
          </T>
          <T size={14} tone="soft">
            {TURNKEY_CAN_OPEN}
          </T>
          {error ? (
            <T size={14} accessibilityRole="alert">
              {error}
            </T>
          ) : null}
          <Button label="Back up with my wallet" onPress={() => run('signature')} />
        </View>
      </Tray>
    );
  }

  return (
    <Tray title="Back up your balance" stepKey="choose" onClose={onClose}>
      <View style={{ paddingTop: 10, gap: 14 }}>
        <T size={15} tone="soft">
          {`Your private balance lives on this phone. A passkey saved to ${PASSKEY_HOME} brings it back on a new phone or on gloam.trade.`}
        </T>
        {error ? (
          <T size={14} accessibilityRole="alert">
            {error}
          </T>
        ) : null}
        <Button label="Back up with a passkey" onPress={() => run('create')} />
        <Press haptic="select" onPress={() => run('use')} style={{ alignSelf: 'center', paddingVertical: 8 }}>
          <T size={14} tone="soft">
            I already have a Gloam passkey
          </T>
        </Press>
      </View>
    </Tray>
  );
}
