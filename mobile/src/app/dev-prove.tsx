import { Redirect } from 'expo-router';
import { useState } from 'react';
import { ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Button } from '@/components/Button';
import { T } from '@/components/T';
import { prove } from '@/money/prover';
import { UNSHIELD_EXPECTED, UNSHIELD_FIXTURE } from '@/money/prover/fixture';
import { usePalette } from '@/theme';

type Run = { n: number; loadMs: number; proveMs: number; ok: boolean };

/**
 * Development only: makes a real Gloam cash-out proof on this device with
 * made-up inputs, and shows how long fetching the circuit files and proving took.
 */
export default function DevProve() {
  const p = usePalette();
  const insets = useSafeAreaInsets();
  const [runs, setRuns] = useState<Run[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!__DEV__) return <Redirect href="/" />;

  const go = async () => {
    setBusy(true);
    setError(null);
    try {
      const out = await prove('unshield', UNSHIELD_FIXTURE);
      const ok = out.publicSignals.includes(UNSHIELD_EXPECTED.root) && out.publicSignals.includes(UNSHIELD_EXPECTED.nullifier);
      setRuns((r) => [...r, { n: r.length + 1, loadMs: out.loadMs, proveMs: out.proveMs, ok }]);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <ScrollView style={{ flex: 1, backgroundColor: p.bg }} contentContainerStyle={{ padding: 20, paddingTop: insets.top + 20, gap: 16 }}>
      <T size={20} weight="bold">
        Prover check
      </T>
      <T size={14} tone="soft">
        A real cash-out proof with made-up inputs. The first run fetches the circuit files.
      </T>
      <Button label={busy ? 'Proving' : 'Make a proof'} busy={busy} onPress={go} />
      {runs.map((r) => (
        <View key={r.n} testID={`run-${r.n}`} style={{ padding: 14, borderRadius: 16, backgroundColor: p.surface, gap: 4 }}>
          <T size={14}>{`Run ${r.n}: ${r.ok ? 'proof checks out' : 'wrong public signals'}`}</T>
          <T size={12} tone="soft">{`Files ${r.loadMs} ms, proof ${r.proveMs} ms`}</T>
        </View>
      ))}
      {error ? (
        <T size={14} tone="danger">
          {error}
        </T>
      ) : null}
    </ScrollView>
  );
}
