import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import { router } from 'expo-router';
import { useEffect, useState, type ReactNode } from 'react';
import { Linking, Platform, ScrollView, View } from 'react-native';
import { BIO_NAME, SELLS_NAMES } from '@/data/platform';
import Animated, { FadeIn, FadeOut, LinearTransition, useAnimatedStyle, withTiming } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AvatarCarousel } from '@/components/AvatarCarousel';
import { useBarSpace } from '@/components/TabBar';
import { Button } from '@/components/Button';
import { Icon, type IconName } from '@/components/Icon';
import { Press } from '@/components/Press';
import { Segmented } from '@/components/Segmented';
import { T } from '@/components/T';
import { Toggle } from '@/components/Toggle';
import { handOff, Tray } from '@/components/Tray';
import { FEMALE, MALE, shuffled } from '@/data/avatars';
import { useIdentity } from '@/money/addresses';
import { BackupTray, Words } from '@/flows/BackupTray';
import { LiveBackupTray } from '@/flows/LiveBackupTray';
import { DeleteAccountTray } from '@/flows/DeleteAccountTray';
import { Avatar, Face } from '@/flows/SendFlow';
import { personLabel, usePeople } from '@/people';
import { privateNetworkNamed } from '@/data/networks';
import { NetworkList } from '@/flows/NetworkTray';
import { useAuth } from '@/auth/Auth';
import { useSession, type Prefs } from '@/session';
import { buildLabel } from '@/data/build';
import { WEB_TOOLS } from '@/data/flags';
import { MONEY_LIVE, PREVIEW_MONEY } from '@/data/mode';
import { useMoney } from '@/money/MoneyProvider';
import { NameFlow } from '@/flows/NameFlow';
import { SwapFlow } from '@/flows/SwapFlow';
import { allowNotifications, notificationsAllowed } from '@/notify';
import { confirmWithBiometrics } from '@/security/biometrics';
import { ease, motion, usePalette, useTheme, type Appearance } from '@/theme';

type Open = null | 'lock' | 'backup' | 'livebackup' | 'phrase' | 'face' | 'signout' | 'delete' | 'people' | 'network' | 'name' | 'swap';

const LOCK: { value: Prefs['autoLock']; label: string; short: string }[] = [
  { value: 'now', label: 'At once', short: 'At once' },
  { value: '1m', label: 'After 1 minute', short: '1 min' },
  { value: '5m', label: 'After 5 minutes', short: '5 min' },
];

const LOOKS: { value: Appearance; icon: IconName; label: string }[] = [
  { value: 'system', icon: 'contrast', label: 'Match phone' },
  { value: 'light', icon: 'sun', label: 'Light' },
  { value: 'dark', icon: 'moon', label: 'Dark' },
];

/** Settings: who you are, how the app locks, your backup, and how it looks. */
export default function Settings() {
  const barSpace = useBarSpace();
  const p = usePalette();
  const insets = useSafeAreaInsets();
  const { appearance, setAppearance } = useTheme();
  const s = useSession();
  const who = useIdentity();
  const auth = useAuth();
  const [open, setOpen] = useState<Open>(null);
  const [copied, setCopied] = useState(false);
  const people = usePeople();
  const money = useMoney();
  // With real money on and no @name yet: claim one here, paid privately (not in the store apps, see SELLS_NAMES).
  const canClaim = SELLS_NAMES && MONEY_LIVE && money.status === 'ready' && !money.name && Boolean(money.planName);

  // If the phone has turned Gloam's notifications off, the switch says so.
  useEffect(() => {
    if (!s.prefs.notify) return;
    notificationsAllowed().then((ok) => {
      if (!ok && Platform.OS !== 'web') s.setPref('notify', false);
    });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1600);
    return () => clearTimeout(t);
  }, [copied]);

  return (
    <View style={{ flex: 1, backgroundColor: p.bg }}>
      <ScrollView contentContainerStyle={{ paddingTop: insets.top + 10, paddingBottom: barSpace, paddingHorizontal: 22 }} showsVerticalScrollIndicator={false}>
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', height: 44 }}>
          <T size={20} weight="bold">
            Settings
          </T>
          <LookSwitch value={appearance} onChange={setAppearance} />
        </View>

        <View style={{ alignItems: 'center', marginTop: 22 }}>
          <Press haptic="select" onPress={() => setOpen('face')} accessibilityLabel="Change your face">
            <Avatar name={who.seed} size={76} source={s.avatar ?? undefined} />
            <View style={{ position: 'absolute', right: -2, bottom: -2, width: 28, height: 28, borderRadius: 14, backgroundColor: p.bg, alignItems: 'center', justifyContent: 'center' }}>
              <View style={{ width: 24, height: 24, borderRadius: 12, backgroundColor: p.ink, alignItems: 'center', justifyContent: 'center' }}>
                <Icon name="exchange" size={13} color={p.onInk} />
              </View>
            </View>
          </Press>
          <T size={20} weight="bold" style={{ marginTop: 12 }}>
            {who.label}
          </T>
          {PREVIEW_MONEY || !who.tag ? null : (
          <Press
            haptic="select"
            onPress={async () => {
              await Clipboard.setStringAsync(who.tag ?? '');
              Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
              setCopied(true);
            }}
            accessibilityLabel={copied ? 'Copied' : 'Copy your private address'}
            style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 4, paddingVertical: 4, paddingHorizontal: 8 }}>
            <T size={14} tone="soft">
              {copied ? 'Copied' : `${(who.tag ?? '').slice(0, 10)}…${(who.tag ?? '').slice(-6)}`}
            </T>
            <Icon name={copied ? 'check' : 'copy'} size={14} color={p.textSoft} />
          </Press>
          )}
          {canClaim ? (
            <Press
              haptic="select"
              onPress={() => setOpen('name')}
              accessibilityLabel="Get your @name"
              style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 10, paddingHorizontal: 14, height: 34, borderRadius: 17, backgroundColor: p.surface }}>
              <Icon name="person" size={15} color={p.text} />
              <T size={14} weight="medium">
                Get your @name
              </T>
            </Press>
          ) : null}
        </View>

        <Section title="Security" note={`${BIO_NAME} guards opening the app and every send.`}>
          <Row icon="scan" title={BIO_NAME} right={<Toggle label={BIO_NAME} value={s.prefs.faceId} onChange={(v) => s.setPref('faceId', v)} />} />
          {s.prefs.faceId ? <Row icon="lock" title="Lock again" value={LOCK.find((l) => l.value === s.prefs.autoLock)?.short} onPress={() => setOpen('lock')} /> : null}
          <Row icon="eyeOff" title="Hide amounts on open" right={<Toggle label="Hide amounts on open" value={s.prefs.hideOnOpen} onChange={(v) => s.setPref('hideOnOpen', v)} />} last />
        </Section>

        <Section title="Payments">
          <Row icon="person" title="People" value={people.saved.length ? String(people.saved.length) : undefined} onPress={() => setOpen('people')} />
          <Row icon="globe" title="Default network" value={privateNetworkNamed(s.prefs.defaultNetwork).name} onPress={() => setOpen('network')} last />
        </Section>

        {auth.live ? (
          money.status === 'nobackup' ? (
            <Section title="Backup" note="Your sign-in brings your wallet back. Your private balance needs its own backup.">
              <Row icon="key" title="Backup" value="Not yet" onPress={() => setOpen('livebackup')} last />
            </Section>
          ) : (
            <Section
              title="Backup"
              note={
                money.backupKey === 'passkey'
                  ? 'Your sign-in brings your wallet back, and your passkey brings your private balance.'
                  : money.backupKey === 'signature'
                    ? "Backed up with your wallet's signature, which Turnkey could also open."
                    : 'Your sign-in brings your wallet back on any phone.'
              }>
              <Row icon="key" title="Backup" right={<Done />} last />
            </Section>
          )
        ) : (
          <Section title="Backup" note={s.backedUp ? 'A lost phone loses nothing.' : 'Takes a few seconds, so a lost phone loses nothing.'}>
            <Row icon="key" title="Backup" value={s.backedUp ? undefined : 'Not yet'} right={s.backedUp ? <Done /> : undefined} onPress={s.backedUp ? undefined : () => setOpen('backup')} />
            <Row icon="words" title="Recovery phrase" onPress={() => setOpen('phrase')} last />
          </Section>
        )}

        <Section title="Notifications" note="We tell you money landed, never how much.">
          <Row
            icon="bell"
            title="Payments in"
            right={
              <Toggle
                label="Payment notifications"
                value={s.prefs.notify}
                onChange={async (v) => {
                  // Turning it on asks the phone; if the phone says no, it stays off.
                  if (v && Platform.OS !== 'web' && !(await allowNotifications())) return;
                  s.setPref('notify', v);
                }}
              />
            }
            last={Platform.OS !== 'ios'}
          />
          {Platform.OS === 'ios' ? <Row icon="phone" title="Live Activities" onPress={() => router.push('/live')} last /> : null}
        </Section>

        <Section title="About">
          <Row icon="help" title="Help" onPress={() => Linking.openURL('https://gloam.trade/docs')} />
          <Row icon="lock" title="How privacy works" onPress={() => Linking.openURL('https://gloam.trade/security')} />
          <Row icon="doc" title="Terms" onPress={() => Linking.openURL('https://gloam.trade/terms')} />
          <Row icon="doc" title="Privacy" onPress={() => Linking.openURL('https://gloam.trade/privacy')} last />
        </Section>

        <T size={12} tone="faint" style={{ marginTop: 14, paddingHorizontal: 4 }}>
          Payroll and partner tools live on gloam.trade. {buildLabel()}.
        </T>

        <View style={{ marginTop: 18, gap: 4 }}>
          <Button label="Sign out" kind="secondary" onPress={() => setOpen('signout')} />
          <Press haptic="select" onPress={() => setOpen('delete')} style={{ alignSelf: 'center', paddingVertical: 12 }}>
            <T size={14} weight="medium" tone="danger">
              Delete account
            </T>
          </Press>
        </View>
      </ScrollView>

      {open === 'backup' ? <BackupTray onClose={() => setOpen(null)} /> : null}
      {open === 'livebackup' ? <LiveBackupTray onClose={() => setOpen(null)} /> : null}
      {open === 'phrase' ? <PhraseTray faceId={s.prefs.faceId} onClose={() => setOpen(null)} /> : null}
      {open === 'face' ? <FaceTray onClose={() => setOpen(null)} /> : null}
      {open === 'people' ? <PeopleTray onClose={() => setOpen(null)} /> : null}
      {open === 'delete' ? <DeleteAccountTray onClose={() => setOpen(null)} /> : null}
      {open === 'name' ? (
        <NameFlow
          onClose={() => setOpen(null)}
          onSwap={
            WEB_TOOLS
              ? () => {
                  handOff();
                  setOpen('swap');
                }
              : undefined
          }
        />
      ) : null}
      {open === 'swap' ? <SwapFlow onClose={() => setOpen(null)} /> : null}
      {open === 'lock' ? (
        <Tray title="Lock again" stepKey="lock" onClose={() => setOpen(null)}>
          <Choices
            value={s.prefs.autoLock}
            options={LOCK}
            onPick={(v) => {
              s.setPref('autoLock', v);
              setOpen(null);
            }}
          />
        </Tray>
      ) : null}
      {open === 'network' ? (
        <Tray title="Default network" stepKey="network" onClose={() => setOpen(null)}>
          <NetworkList
            value={privateNetworkNamed(s.prefs.defaultNetwork).name}
            onPick={(n) => {
              s.setPref('defaultNetwork', n);
              setOpen(null);
            }}
          />
        </Tray>
      ) : null}
      {open === 'signout' ? (
        <Tray title="Sign out" stepKey="signout" onClose={() => setOpen(null)}>
          <View style={{ paddingTop: 10, gap: 14 }}>
            <T size={14} tone="soft">
              {s.backedUp || auth.live
                ? 'Your money stays yours. Sign back in the same way you signed up.'
                : "You haven't backed up. Without a backup this wallet can't come back on any phone."}
            </T>
            {s.backedUp || auth.live ? null : (
              <Button
                label="Back up first"
                onPress={() => {
                  handOff();
                  setOpen('backup');
                }}
              />
            )}
            <Press
              haptic="select"
              onPress={() => {
                setOpen(null);
                auth.signOut().catch(() => {});
                s.signOut();
                router.replace('/welcome');
              }}
              style={{ alignSelf: 'center', paddingVertical: 10 }}>
              <T size={14} weight="medium" tone="danger">
                {s.backedUp || auth.live ? 'Sign out' : 'Sign out anyway'}
              </T>
            </Press>
          </View>
        </Tray>
      ) : null}
    </View>
  );
}

function Section({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  const p = usePalette();
  return (
    <View style={{ marginTop: 28 }}>
      <T size={14} weight="medium" tone="soft" style={{ marginBottom: 8, paddingHorizontal: 4 }}>
        {title}
      </T>
      <View style={{ borderRadius: 20, backgroundColor: p.surface, paddingLeft: 16 }}>{children}</View>
      {note ? (
        <T size={13} tone="soft" style={{ marginTop: 8, paddingHorizontal: 4 }}>
          {note}
        </T>
      ) : null}
    </View>
  );
}

function Done() {
  const p = usePalette();
  return (
    <View style={{ width: 22, height: 22, borderRadius: 11, backgroundColor: p.seal, alignItems: 'center', justifyContent: 'center' }} accessibilityLabel="On">
      <Icon name="check" size={13} color="#FFFFFF" />
    </View>
  );
}

/** One line per setting: an icon, the name, and its value or switch on the right. The rule starts at the text, like the phone's own Settings. */
function Row({ icon, title, value, right, onPress, last }: { icon: IconName; title: string; value?: string; right?: ReactNode; onPress?: () => void; last?: boolean }) {
  const p = usePalette();
  const body = (
    <>
      <Icon name={icon} size={20} color={p.text} />
      <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 54, paddingRight: 16, borderBottomWidth: last ? 0 : 1, borderBottomColor: p.line }}>
        <T size={16} numberOfLines={1} style={{ flex: 1 }}>
          {title}
        </T>
        {value ? (
          <T size={15} tone="soft" numberOfLines={1}>
            {value}
          </T>
        ) : null}
        {right ?? (onPress ? <Icon name="chevron" size={16} color={p.textFaint} /> : null)}
      </View>
    </>
  );
  const style = { flexDirection: 'row' as const, alignItems: 'center' as const, gap: 14 };
  return onPress ? (
    <Press haptic="select" scaleTo={0.985} onPress={onPress} accessibilityLabel={value ? `${title}, ${value}` : title} style={style}>
      {body}
    </Press>
  ) : (
    <View style={style}>{body}</View>
  );
}

/** A short list to pick one from, with a check on the current choice. */
function Choices<V extends string>({ value, options, onPick }: { value: V; options: { value: V; label: string }[]; onPick: (v: V) => void }) {
  const p = usePalette();
  return (
    <View style={{ marginTop: 8 }}>
      {options.map((o, i) => {
        const on = o.value === value;
        return (
          <Press
            key={o.value}
            haptic="select"
            onPress={() => onPick(o.value)}
            accessibilityLabel={o.label}
            accessibilityState={{ selected: on }}
            style={{ flexDirection: 'row', alignItems: 'center', minHeight: 52, borderTopWidth: i === 0 ? 0 : 1, borderTopColor: p.line }}>
            <T size={16} weight={on ? 'medium' : 'regular'} style={{ flex: 1 }}>
              {o.label}
            </T>
            {on ? <Icon name="check" size={18} color={p.text} /> : null}
          </Press>
        );
      })}
    </View>
  );
}

const LOOK = 38;

/** Match the phone, light or dark: three icons at the top of Settings, so it's one tap. */
function LookSwitch({ value, onChange }: { value: Appearance; onChange: (a: Appearance) => void }) {
  const p = usePalette();
  const index = Math.max(0, LOOKS.findIndex((l) => l.value === value));
  const pill = useAnimatedStyle(() => ({ transform: [{ translateX: withTiming(index * LOOK, motion) }] }));
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel="Appearance" style={{ flexDirection: 'row', padding: 3, borderRadius: 20, backgroundColor: p.surface }}>
      <Animated.View style={[{ position: 'absolute', left: 3, top: 3, width: LOOK, height: 34, borderRadius: 17, backgroundColor: p.ink }, pill]} />
      {LOOKS.map((l) => {
        const on = l.value === value;
        return (
          <Press
            key={l.value}
            haptic="select"
            onPress={() => onChange(l.value)}
            accessibilityRole="radio"
            accessibilityLabel={l.label}
            accessibilityState={{ selected: on }}
            hitSlop={6}
            style={{ width: LOOK, height: 34, alignItems: 'center', justifyContent: 'center' }}>
            <Icon name={l.icon} size={18} color={on ? p.onInk : p.textSoft} />
          </Press>
        );
      })}
    </View>
  );
}

/** The people you saved after paying them, each with a way to remove them. */
function PeopleTray({ onClose }: { onClose: () => void }) {
  const p = usePalette();
  const { saved, remove } = usePeople();
  return (
    <Tray title="People" stepKey="people" onClose={onClose}>
      {saved.length === 0 ? (
        <T size={14} tone="soft" style={{ paddingTop: 10, paddingBottom: 6 }}>
          After you pay someone, save them from the done screen to pay them again in one tap.
        </T>
      ) : (
        <View style={{ paddingTop: 6 }}>
          {saved.map((to, i) => (
            <Animated.View
              key={to}
              exiting={FadeOut.duration(180)}
              layout={LinearTransition.duration(260).easing(ease)}
              style={{ flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 10, borderBottomWidth: i === saved.length - 1 ? 0 : 1, borderBottomColor: p.line }}>
              <Face to={to} size={40} />
              <T size={16} numberOfLines={1} style={{ flex: 1 }}>
                {personLabel(to)}
              </T>
              <Press
                haptic="select"
                onPress={() => remove(to)}
                accessibilityLabel={`Remove ${personLabel(to)}`}
                style={{ width: 36, height: 36, borderRadius: 18, backgroundColor: p.surface, alignItems: 'center', justifyContent: 'center' }}>
                <Icon name="close" size={16} color={p.textSoft} />
              </Press>
            </Animated.View>
          ))}
        </View>
      )}
    </Tray>
  );
}

/** Shows the words only after a deliberate tap (and Face ID, when it's on). */
function PhraseTray({ faceId, onClose }: { faceId: boolean; onClose: () => void }) {
  const [shown, setShown] = useState(false);
  if (shown) {
    return (
      <Tray title="Recovery phrase" stepKey="words" onClose={onClose}>
        <Words />
        <View style={{ marginTop: 18 }}>
          <Button label="Hide" kind="secondary" onPress={onClose} />
        </View>
      </Tray>
    );
  }
  return (
    <Tray title="Recovery phrase" stepKey="ask" onClose={onClose}>
      <View style={{ paddingTop: 10, gap: 14 }}>
        <T size={14} tone="soft">
          Anyone who sees these words can take your money. Check nobody is looking, and never type them into a website.
        </T>
        <Button
          label={faceId ? `Show with ${BIO_NAME}` : 'Show my words'}
          icon={faceId ? 'scan' : 'eye'}
          onPress={async () => {
            if (faceId && !(await confirmWithBiometrics('Show your recovery phrase'))) return;
            Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
            setShown(true);
          }}
        />
      </View>
    </Tray>
  );
}

/** Pick a different face, the same swipe as at sign-up. */
function FaceTray({ onClose }: { onClose: () => void }) {
  const { avatar, setAvatar } = useSession();
  const startMale = avatar === null || MALE.includes(avatar);
  const [gender, setGender] = useState<'male' | 'female'>(startMale ? 'male' : 'female');
  const [deal, setDeal] = useState(0);
  const [lineup, setLineup] = useState<number[]>(() => {
    const pool = startMale ? MALE : FEMALE;
    return avatar !== null && pool.includes(avatar) ? [avatar, ...shuffled(pool.filter((a) => a !== avatar))] : shuffled(pool);
  });
  const [face, setFace] = useState<number>(lineup[0]);
  return (
    <Tray title="Your face" stepKey="face" onClose={onClose}>
      <View style={{ paddingTop: 14 }}>
        <Segmented<'male' | 'female'>
          value={gender}
          onChange={(g) => {
            setGender(g);
            const next = shuffled(g === 'male' ? MALE : FEMALE);
            setLineup(next);
            setFace(next[0]);
            setDeal((d) => d + 1);
          }}
          options={[
            { value: 'male', label: 'Male' },
            { value: 'female', label: 'Female' },
          ]}
        />
        <Animated.View key={`${gender}-${deal}`} entering={FadeIn.duration(320)} style={{ marginTop: 20, marginHorizontal: -22 }}>
          <AvatarCarousel faces={lineup} onChange={setFace} />
        </Animated.View>
        <View style={{ marginTop: 20 }}>
          <Button
            label="Use this"
            onPress={() => {
              setAvatar(face);
              Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
              onClose();
            }}
          />
        </View>
      </View>
    </Tray>
  );
}
