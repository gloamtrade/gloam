import { Redirect } from 'expo-router';
import { useState } from 'react';
import { ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Button } from '@/components/Button';
import { T } from '@/components/T';
import { MONEY_NETWORKS } from '@/money/config';
import { engine } from '@/money/engine';
import { prove } from '@/money/prover';
import { UNSHIELD_EXPECTED, UNSHIELD_FIXTURE } from '@/money/prover/fixture';
import { usePalette } from '@/theme';

type Run = { n: number; loadMs: number; proveMs: number; ok: boolean };

/**
 * Development and test builds only: makes a real Gloam cash-out proof on this device with
 * made-up inputs, and shows how long fetching the circuit files and proving took.
 */
export default function DevProve() {
  const p = usePalette();
  const insets = useSafeAreaInsets();
  const [runs, setRuns] = useState<Run[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [engineLine, setEngineLine] = useState<string | null>(null);
  const [swapLine, setSwapLine] = useState<string | null>(null);

  // Debug builds, or a test build made with EXPO_PUBLIC_DEV_TOOLS=1 (never a store build).
  if (!__DEV__ && process.env.EXPO_PUBLIC_DEV_TOOLS !== '1') return <Redirect href="/" />;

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

  // The money engine on this device: a note for 1 USDC on Base, opened again, and its deposit proof.
  const checkEngine = async () => {
    setBusy(true);
    setError(null);
    try {
      const usdc = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
      const pong = await engine.ping();
      const note = await engine.makeNote(1_000_000n, usdc);
      const again = await engine.openNote(note.secret, 1_000_000n, usdc);
      const proof = await engine.proveShield(note, 1_000_000n, usdc);
      const fits = again.commitment === note.commitment && proof.publicSignals[0] === BigInt(note.commitment).toString();
      setEngineLine(`SDK ${pong.sdk}: note ${fits ? 'opens and proves' : 'does not match'}, files ${proof.loadMs} ms, proof ${proof.proveMs} ms`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  // Private swaps on this device, read only: the router's coins on Robinhood Chain and a live quote for 10 USDG.
  const checkSwaps = async () => {
    setBusy(true);
    setError(null);
    try {
      const rh = MONEY_NETWORKS.find((n) => n.chainId === 4663)!;
      const usdg = rh.stables[0];
      const gloam = rh.priced.find((t) => t.symbol === 'GLOAM')!;
      const t0 = Date.now();
      const { assets, routerVersion } = await engine.swapAssets(rh.chainId);
      const known = [...rh.stables, ...rh.priced].filter((t) => assets.includes(t.address.toLowerCase())).map((t) => t.symbol);
      const q = await engine.swapQuote({ chainId: rh.chainId, pool: rh.pool, rpc: rh.rpc }, usdg.address, gloam.address, 10_000_000n);
      const said = 'id' in q && !q.stop ? `10 USDG gets about ${(Number(q.amountOut) / 1e18).toFixed(2)} GLOAM` : `stopped: ${'stop' in q && q.stop ? q.stop.message : 'no quote'}`;
      setSwapLine(`Router v${routerVersion ?? '?'} on Robinhood Chain takes ${known.join(', ') || 'nothing the app knows'}; ${said} (${Date.now() - t0} ms)`);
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
      <Button label="Check the money engine" kind="secondary" busy={busy} onPress={checkEngine} />
      <Button label="Check swaps" kind="secondary" busy={busy} onPress={checkSwaps} />
      {swapLine ? (
        <T size={14} testID="swap-line">
          {swapLine}
        </T>
      ) : null}
      {engineLine ? (
        <T size={14} testID="engine-line">
          {engineLine}
        </T>
      ) : null}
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
