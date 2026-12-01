import * as Haptics from 'expo-haptics';
import { Redirect, router } from 'expo-router';
import { useEffect, useState } from 'react';
import { AppState, Platform, ScrollView, StyleSheet, View } from 'react-native';
import Animated, { FadeIn, FadeInDown, LinearTransition } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';

import { Amount, SmallAmount } from '@/components/Amount';
import { Button } from '@/components/Button';
import { Icon, type IconName } from '@/components/Icon';
import { Orbit } from '@/components/Loaders';
import { Mark } from '@/components/Mark';
import { Press } from '@/components/Press';
import { Segmented } from '@/components/Segmented';
import { T } from '@/components/T';
import { Tray } from '@/components/Tray';
import { GlassFill } from '@/components/Glass';
import { Glow } from '@/components/Glow';
import { activity as seed, balance as start, me, type Move } from '@/data/mock';
import { Image } from 'expo-image';

import { COIN_NETWORK, NETWORKS } from '@/data/networks';
import { AddFlow } from '@/flows/AddFlow';
import { ALL, balanceOn, NetworkStack, NetworkTray } from '@/flows/NetworkTray';
import { BalanceTray } from '@/flows/BalanceTray';
import { ReceiveFlow } from '@/flows/ReceiveFlow';
import { Avatar, SendFlow } from '@/flows/SendFlow';
import { useSession } from '@/session';
import { usePalette, useTheme, type Appearance } from '@/theme';

type Open = null | 'send' | 'receive' | 'add' | 'balance' | 'cashout' | 'settings' | 'network';

export default function Home() {
  const p = usePalette();
  const insets = useSafeAreaInsets();
  const session = useSession();
  const [open, setOpen] = useState<Open>(null);
  const [sealed, setSealed] = useState(false);
  const [moves, setMoves] = useState<Move[]>(session.fresh ? [] : seed);
  const [balance, setBalance] = useState(session.fresh ? 0 : start);
  const [covered, setCovered] = useState(false);
  const [net, setNet] = useState(ALL);

  // Nothing private shows in the app switcher.
  useEffect(() => {
    if (Platform.OS === 'web') return;
    const sub = AppState.addEventListener('change', (s) => setCovered(s !== 'active'));
    return () => sub.remove();
  }, []);

  const onNet = (m: Move) => net === ALL || COIN_NETWORK[m.coin] === net;
  const arriving = moves.find((m) => m.state === 'arriving' && onNet(m));
  const settled = moves.filter((m) => m.state !== 'arriving' && onNet(m));
  const shown = net === ALL ? balance : balanceOn(net, session.fresh);
  const chosen = NETWORKS.find((n) => n.name === net);

  if (!session.onboarded) return <Redirect href="/welcome" />;

  return (
    <View style={{ flex: 1, backgroundColor: p.bg }}>
      <Glow height={520} />
      <ScrollView contentContainerStyle={{ paddingTop: insets.top + 10, paddingBottom: 140, paddingHorizontal: 22 }} showsVerticalScrollIndicator={false}>
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', height: 44 }}>
          <Press
            haptic="select"
            onPress={() => setOpen('network')}
            accessibilityLabel={`Network: ${net}`}
            style={{ flexDirection: 'row', alignItems: 'center', gap: 8, height: 40, paddingLeft: 8, paddingRight: 12, borderRadius: 20, overflow: 'hidden' }}>
            <GlassFill radius={20} interactive />
            <View>{chosen ? <Image source={chosen.logo} style={{ width: 24, height: 24, borderRadius: 7 }} /> : <NetworkStack size={22} />}</View>
            <T size={14} weight="medium">
              {net}
            </T>
            <View style={{ transform: [{ rotate: '90deg' }] }}>
              <Icon name="chevron" size={14} color={p.textSoft} />
            </View>
          </Press>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            <Press
              haptic="select"
              onPress={() => setSealed((v) => !v)}
              accessibilityLabel={sealed ? 'Show amounts' : 'Hide amounts'}
              style={{ width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' }}>
              <GlassFill radius={20} interactive />
              <View>
                <Icon name={sealed ? 'eyeOff' : 'eye'} size={20} color={p.text} />
              </View>
            </Press>
            <Press haptic="select" onPress={() => setOpen('settings')} accessibilityLabel="Settings">
              <Avatar name={me.name} size={40} source={session.avatar ?? undefined} />
            </Press>
          </View>
        </View>

        <Press haptic="select" scaleTo={0.985} onPress={() => setOpen('balance')} style={{ marginTop: 44 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: p.seal }} />
            <T size={15} tone="soft">
              Private balance
            </T>
          </View>
          <View style={{ marginTop: 10, minHeight: 56, justifyContent: 'center' }}>
            <Amount key={`${sealed ? 's' : 'o'}-${net}`} value={shown} size={48} sealed={sealed} />
          </View>
          <T size={15} tone="faint" style={{ marginTop: 6 }}>
            @{me.name}
          </T>
        </Press>

        {arriving ? (
          <Animated.View entering={FadeInDown.delay(120)} style={{ marginTop: 28, flexDirection: 'row', alignItems: 'center', gap: 14, padding: 16, borderRadius: 22, backgroundColor: p.surface }}>
            <Orbit size={40} />
            <View style={{ flex: 1 }}>
              <T size={16} weight="medium">
                From Coinbase
              </T>
              <T size={14} tone="soft">
                Arriving, private in 2 min
              </T>
            </View>
            <SmallAmount value={arriving.usd} sealed={sealed} sign="+" coin={arriving.coin} />
          </Animated.View>
        ) : null}

        {!session.backedUp ? (
          <Press haptic="select" onPress={() => setOpen('settings')} style={{ marginTop: 28, flexDirection: 'row', alignItems: 'center', gap: 14, padding: 16, borderRadius: 22, borderWidth: 1.5, borderColor: p.line }}>
            <View style={{ width: 40, height: 40, borderRadius: 20, backgroundColor: p.surface, alignItems: 'center', justifyContent: 'center' }}>
              <Icon name="key" size={20} color={p.text} />
            </View>
            <View style={{ flex: 1 }}>
              <T size={16} weight="medium">
                Back up your wallet
              </T>
              <T size={14} tone="soft">
                Takes a few seconds
              </T>
            </View>
            <Icon name="chevron" size={16} color={p.textFaint} />
          </Press>
        ) : null}

        <T size={18} weight="bold" style={{ marginTop: 34, marginBottom: 6 }}>
          Activity
        </T>
        {settled.length === 0 ? (
          <View style={{ alignItems: 'center', paddingVertical: 36, gap: 6 }}>
            <T size={16} weight="medium">
              No payments yet
            </T>
            <T size={15} tone="soft" style={{ textAlign: 'center' }}>
              Add money from any wallet or exchange. Only you will see it here.
            </T>
            <View style={{ marginTop: 14 }}>
              <Button label="Add money" icon="plus" kind="secondary" onPress={() => setOpen('add')} />
            </View>
          </View>
        ) : null}
        <Animated.View layout={LinearTransition.springify().damping(30)}>
          {settled.map((m, i) => (
            <Animated.View key={m.id} entering={FadeIn.duration(260)} layout={LinearTransition.springify().damping(30)}>
              <Row move={m} sealed={sealed} first={i === 0} />
            </Animated.View>
          ))}
        </Animated.View>
      </ScrollView>

      <View pointerEvents="none" style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: 150 }}>
        <Svg width="100%" height="100%">
          <Defs>
            <LinearGradient id="fade" x1="0" y1="0" x2="0" y2="1">
              <Stop offset="0" stopColor={p.bg} stopOpacity={0} />
              <Stop offset="0.55" stopColor={p.bg} stopOpacity={0.92} />
              <Stop offset="1" stopColor={p.bg} stopOpacity={1} />
            </LinearGradient>
          </Defs>
          <Rect x="0" y="0" width="100%" height="100%" fill="url(#fade)" />
        </Svg>
      </View>
      <View style={{ position: 'absolute', left: 16, right: 16, bottom: Math.max(insets.bottom, 14), flexDirection: 'row', gap: 10 }}>
        <Press
          onPress={() => setOpen('add')}
          accessibilityLabel="Add money"
          style={{ width: 50, height: 50, borderRadius: 25, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' }}>
          <GlassFill radius={25} interactive />
          <View>
            <Icon name="plus" size={22} color={p.text} />
          </View>
        </Press>
        <Button label="Receive" kind="secondary" glass flex onPress={() => setOpen('receive')} />
        <Button label="Send" flex onPress={() => setOpen('send')} />
      </View>

      {open === 'send' || open === 'cashout' ? (
        <SendFlow
          mode={open}
          balance={balance}
          onClose={() => setOpen(null)}
          onDone={(m) => {
            setMoves((ms) => [m, ...ms]);
            setBalance((b) => b - m.usd);
            setOpen(null);
          }}
        />
      ) : null}
      {open === 'receive' ? <ReceiveFlow onClose={() => setOpen(null)} /> : null}
      {open === 'add' ? <AddFlow onClose={() => setOpen(null)} /> : null}
      {open === 'balance' ? <BalanceTray sealed={sealed} onClose={() => setOpen(null)} onCashOut={() => setOpen('cashout')} /> : null}
      {open === 'settings' ? <SettingsTray onClose={() => setOpen(null)} /> : null}
      {open === 'network' ? (
        <NetworkTray
          value={net}
          fresh={session.fresh}
          sealed={sealed}
          onClose={() => setOpen(null)}
          onPick={(n) => {
            setNet(n);
            setOpen(null);
          }}
        />
      ) : null}

      {covered ? (
        <View style={[StyleSheet.absoluteFill, { backgroundColor: p.bg, alignItems: 'center', justifyContent: 'center' }]}>
          <Mark size={56} ink={p.ink} paper={p.bg} />
        </View>
      ) : null}
    </View>
  );
}

const KIND: Record<Move['kind'], { icon: IconName; sign: '+' | '−' }> = {
  in: { icon: 'down', sign: '+' },
  out: { icon: 'up', sign: '−' },
  add: { icon: 'plus', sign: '+' },
  cashout: { icon: 'bank', sign: '−' },
};

/** One line per payment: who (or what) first, then what happened and when. */
function Row({ move, sealed }: { move: Move; sealed: boolean; first: boolean }) {
  const p = usePalette();
  const k = KIND[move.kind];
  const person = move.who.startsWith('@');
  const link = move.who === 'Claim link';
  const title = person || link ? move.who : move.kind === 'cashout' ? 'Cash out' : move.who.replace(/^From /, '');
  const sub = move.kind === 'cashout' ? `${move.who.replace(/^To /, '')} · ${move.when}` : move.when;
  const dir: IconName = move.kind === 'in' || move.kind === 'add' ? 'down' : 'up';
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 16, paddingVertical: 13 }}>
      <View>
        {person ? (
          <Avatar name={move.who.slice(1)} size={44} />
        ) : (
          <View style={{ width: 44, height: 44, borderRadius: 22, backgroundColor: p.surface, alignItems: 'center', justifyContent: 'center' }}>
            <Icon name={link ? 'link' : k.icon} size={20} color={p.text} />
          </View>
        )}
        <View style={{ position: 'absolute', right: -3, bottom: -3, width: 22, height: 22, borderRadius: 11, backgroundColor: p.bg, alignItems: 'center', justifyContent: 'center' }}>
          <View style={{ width: 18, height: 18, borderRadius: 9, backgroundColor: p.ink, alignItems: 'center', justifyContent: 'center' }}>
            <Icon name={dir} size={11} color={p.onInk} />
          </View>
        </View>
      </View>
      <View style={{ flex: 1, gap: 3 }}>
        <T size={16} weight="medium">
          {title}
        </T>
        <T size={14} tone="soft">
          {sub}
        </T>
      </View>
      <SmallAmount value={move.usd} sealed={sealed} sign={k.sign} coin={move.coin} />
    </View>
  );
}

function SettingsTray({ onClose }: { onClose: () => void }) {
  const p = usePalette();
  const { appearance, setAppearance } = useTheme();
  const { backedUp, setBackedUp, signOut } = useSession();
  const rows: [string, string, IconName][] = [
    ['Face ID', 'To open the app and to send', 'scan'],
    ['Backup', backedUp ? 'Passkey, turned on' : 'Not yet. Tap to back up', 'key'],
    ['Notifications', 'Say a payment came in, never how much', 'bell'],
    ['Hide amounts on open', 'Off', 'eyeOff'],
  ];
  return (
    <Tray title="Settings" stepKey="settings" onClose={onClose}>
      <View style={{ paddingTop: 14 }}>
        <T size={14} tone="soft" style={{ marginBottom: 8 }}>
          Appearance
        </T>
        <Segmented<Appearance>
          value={appearance}
          onChange={setAppearance}
          options={[
            { value: 'system', label: 'System' },
            { value: 'light', label: 'Light' },
            { value: 'dark', label: 'Dark' },
          ]}
        />
        <View style={{ height: 10 }} />
        {rows.map(([a, b, ic], i) => (
          <Press
            key={a}
            haptic="select"
            onPress={() => {
              Haptics.selectionAsync();
              if (a === 'Backup' && !backedUp) setBackedUp(true);
            }}
            style={{ flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 12, borderTopWidth: i === 0 ? 0 : 1, borderTopColor: p.line }}>
            <View style={{ width: 38, height: 38, borderRadius: 19, backgroundColor: p.surface, alignItems: 'center', justifyContent: 'center' }}>
              <Icon name={ic} size={19} color={p.text} />
            </View>
            <View style={{ flex: 1 }}>
              <T size={16}>{a}</T>
              <T size={14} tone="soft">
                {b}
              </T>
            </View>
            <Icon name="chevron" size={16} color={p.textFaint} />
          </Press>
        ))}
        <Press
          haptic="select"
          onPress={() => {
            onClose();
            router.push('/live');
          }}
          style={{ flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 12, borderTopWidth: 1, borderTopColor: p.line }}>
          <View style={{ width: 38, height: 38, borderRadius: 19, backgroundColor: p.surface, alignItems: 'center', justifyContent: 'center' }}>
            <Icon name="phone" size={19} color={p.text} />
          </View>
          <View style={{ flex: 1 }}>
            <T size={16}>Lock Screen and Dynamic Island</T>
            <T size={14} tone="soft">
              See money arriving, without the amount
            </T>
          </View>
          <Icon name="chevron" size={16} color={p.textFaint} />
        </Press>
        <Press haptic="select" onPress={signOut} style={{ paddingVertical: 14, borderTopWidth: 1, borderTopColor: p.line }}>
          <T size={16} tone="danger">
            Sign out
          </T>
        </Press>
        <T size={13} tone="faint" style={{ marginTop: 6 }}>
          Payroll, proofs and partner tools live on gloam.trade.
        </T>
      </View>
    </Tray>
  );
}
