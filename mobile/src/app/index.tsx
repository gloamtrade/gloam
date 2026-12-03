import { Redirect } from 'expo-router';
import { useState } from 'react';
import { ScrollView, useWindowDimensions, View } from 'react-native';
import Animated, { FadeIn, FadeInDown, LinearTransition } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';

import { Amount, SmallAmount, spokenAmount } from '@/components/Amount';
import { Button } from '@/components/Button';
import { Icon } from '@/components/Icon';
import { Orbit } from '@/components/Loaders';
import { Press } from '@/components/Press';
import { T } from '@/components/T';
import { goTab } from '@/components/TabBar';
import { Glow } from '@/components/Glow';
import { me, type Move } from '@/data/mock';
import { useActivity } from '@/activity';
import { useAuth } from '@/auth/Auth';
import { MoveRow, spokenMove } from '@/components/MoveRow';
import { ReceiptTray } from '@/flows/ReceiptTray';
import { BackupTray } from '@/flows/BackupTray';
import { Image } from 'expo-image';

import { COIN_NETWORK, NETWORKS } from '@/data/networks';
import { AddFlow } from '@/flows/AddFlow';
import { ALL, NetworkStack, NetworkTray } from '@/flows/NetworkTray';
import { PREVIEW_MONEY } from '@/data/mode';
import { BalanceTray } from '@/flows/BalanceTray';
import { handOff } from '@/components/Tray';
import { ReceiveFlow } from '@/flows/ReceiveFlow';
import { Avatar, SendFlow } from '@/flows/SendFlow';
import { useSession } from '@/session';
import { ease, usePalette } from '@/theme';

type Open = null | 'send' | 'receive' | 'add' | 'balance' | 'cashout' | 'backup' | 'network' | 'receipt';

/** Home keeps the last few; the rest live in History. */
const RECENT = 5;

export default function Home() {
  const p = usePalette();
  const stack = useWindowDimensions().fontScale >= 1.3;
  const insets = useSafeAreaInsets();
  const session = useSession();
  const [open, setOpen] = useState<Open>(null);
  const sealed = session.hidden;
  const { moves, record, balanceOn } = useActivity();
  const auth = useAuth();
  const [receipt, setReceipt] = useState<Move | null>(null);
  const [net, setNet] = useState(ALL);

  const onNet = (m: Move) => net === ALL || COIN_NETWORK[m.coin] === net;
  const arriving = moves.find((m) => m.state === 'arriving' && onNet(m));
  const settled = moves.filter((m) => m.state !== 'arriving' && onNet(m));
  const openReceipt = (m: Move) => {
    setReceipt(m);
    setOpen('receipt');
  };
  const shown = balanceOn(net);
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
            style={{ flexDirection: 'row', alignItems: 'center', gap: 8, height: 40, paddingLeft: 8, paddingRight: 12, borderRadius: 20, backgroundColor: p.surface }}>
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
              onPress={() => session.setHidden(!sealed)}
              hitSlop={4}
              accessibilityLabel={sealed ? 'Show amounts' : 'Hide amounts'}
              style={{ width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', backgroundColor: p.surface }}>
              <View>
                <Icon name={sealed ? 'eyeOff' : 'eye'} size={20} color={p.text} />
              </View>
            </Press>
            <Press haptic="select" hitSlop={4} onPress={() => goTab('/settings')} accessibilityLabel="Settings">
              <Avatar name={me.name} size={40} source={session.avatar ?? undefined} />
            </Press>
          </View>
        </View>

        <Press
          haptic="select"
          scaleTo={0.985}
          onPress={() => setOpen('balance')}
          accessibilityLabel={`Private balance, ${spokenAmount(shown, sealed)}`}
          accessibilityHint="Shows your coins"
          style={{ marginTop: 44 }}>
          {/* The label leads to the coins behind the number, so it carries the chevron, not a status dot. */}
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
            <T size={14} tone="soft">
              Private balance
            </T>
            <Icon name="chevron" size={14} color={p.textSoft} />
          </View>
          <View style={{ marginTop: 10, minHeight: 56, justifyContent: 'center' }}>
            <Amount key={`${sealed ? 's' : 'o'}-${net}`} value={shown} size={48} sealed={sealed} />
          </View>
          <T size={14} tone="faint" style={{ marginTop: 6 }}>
            @{me.name}
          </T>
          {PREVIEW_MONEY ? (
            <View style={{ alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 12, paddingHorizontal: 10, height: 26, borderRadius: 13, backgroundColor: p.surface }}>
              <Icon name="clock" size={13} color={p.textSoft} />
              <T size={12} weight="medium" tone="soft">
                Preview: sign-in is real, balances are samples
              </T>
            </View>
          ) : null}
        </Press>

        <View style={{ marginTop: 26, flexDirection: 'row', gap: 10 }}>
          <Button label="Receive" kind="secondary" flex onPress={() => setOpen('receive')} />
          <Button label="Send" flex onPress={() => setOpen('send')} />
        </View>

        {arriving ? (
          <Animated.View entering={FadeInDown.delay(120)} style={{ marginTop: 28 }}>
            <Press
              haptic="select"
              scaleTo={0.985}
              onPress={() => openReceipt(arriving)}
              accessibilityLabel={spokenMove(arriving, sealed, arriving.eta ? `arriving, ${arriving.eta.toLowerCase()}` : 'arriving')}
              accessibilityHint="Opens the receipt"
              style={{ flexDirection: 'row', alignItems: 'center', gap: 14, padding: 16, borderRadius: 20, backgroundColor: p.surface }}>
            <Orbit size={40} />
            <View style={{ flex: 1 }}>
              <T size={16} weight="medium" numberOfLines={stack ? 2 : 1}>
                {arriving.who}
              </T>
              <T size={14} tone="soft" numberOfLines={stack ? 2 : 1}>
                {arriving.eta ? `Arriving, ${arriving.eta.toLowerCase()}` : 'Arriving'}
              </T>
              {stack ? (
                <View style={{ alignSelf: 'flex-start', marginTop: 4 }}>
                  <SmallAmount value={arriving.usd} sealed={sealed} sign="+" coin={arriving.coin} />
                </View>
              ) : null}
            </View>
            {stack ? null : <SmallAmount value={arriving.usd} sealed={sealed} sign="+" coin={arriving.coin} />}
            </Press>
          </Animated.View>
        ) : null}

        {!session.backedUp && !auth.live ? (
          <Press haptic="select" onPress={() => setOpen('backup')} style={{ marginTop: 28, flexDirection: 'row', alignItems: 'center', gap: 14, padding: 16, borderRadius: 20, backgroundColor: p.surface }}>
            <View style={{ width: 40, height: 40, borderRadius: 20, backgroundColor: p.bg, alignItems: 'center', justifyContent: 'center' }}>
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

        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 34, marginBottom: 6 }}>
          <T size={18} weight="bold">
            Activity
          </T>
          {settled.length > 0 ? (
            <Press haptic="select" onPress={() => goTab('/history')} accessibilityLabel="See all activity" style={{ flexDirection: 'row', alignItems: 'center', gap: 4, paddingVertical: 6, paddingLeft: 10 }}>
              <T size={14} weight="medium" tone="soft">
                See all
              </T>
              <Icon name="chevron" size={14} color={p.textSoft} />
            </Press>
          ) : null}
        </View>
        {settled.length === 0 ? (
          <View style={{ alignItems: 'center', paddingVertical: 36, gap: 6 }}>
            <T size={16} weight="medium">
              No payments yet
            </T>
            <T size={14} tone="soft" style={{ textAlign: 'center' }}>
              {'Add money from any wallet or exchange.\nOnly you will see it here.'}
            </T>
            <View style={{ marginTop: 14 }}>
              <Button label="Add money" icon="plus" kind="secondary" onPress={() => setOpen('add')} />
            </View>
          </View>
        ) : null}
        <Animated.View layout={LinearTransition.duration(300).easing(ease)}>
          {settled.slice(0, RECENT).map((m) => (
            <Animated.View key={m.id} entering={FadeIn.duration(260)} layout={LinearTransition.duration(300).easing(ease)}>
              <MoveRow move={m} sealed={sealed} onPress={() => openReceipt(m)} />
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
      {open === 'send' || open === 'cashout' ? (
        <SendFlow
          mode={open}
          onClose={() => setOpen(null)}
          onAdd={() => {
            handOff();
            setOpen('add');
          }}
          onDone={record}
          onReceipt={(m) => {
            handOff();
            openReceipt(m);
          }}
        />
      ) : null}
      {open === 'receive' ? (
        <ReceiveFlow
          onClose={() => setOpen(null)}
          onAdd={() => {
            handOff();
            setOpen('add');
          }}
        />
      ) : null}
      {open === 'add' ? <AddFlow onClose={() => setOpen(null)} /> : null}
      {open === 'balance' ? (
        <BalanceTray
          sealed={sealed}
          onClose={() => setOpen(null)}
          onCashOut={() => {
            handOff();
            setOpen('cashout');
          }}
        />
      ) : null}
      {open === 'backup' ? <BackupTray onClose={() => setOpen(null)} /> : null}
      {open === 'receipt' && receipt ? <ReceiptTray move={receipt} sealed={sealed} onClose={() => setOpen(null)} /> : null}
      {open === 'network' ? (
        <NetworkTray
          value={net}
          sealed={sealed}
          onClose={() => setOpen(null)}
          onPick={(n) => {
            setNet(n);
            setOpen(null);
          }}
        />
      ) : null}

    </View>
  );
}
