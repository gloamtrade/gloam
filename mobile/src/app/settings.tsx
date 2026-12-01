import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import { router } from 'expo-router';
import { useEffect, useState, type ReactNode } from 'react';
import { Linking, Platform, ScrollView, View } from 'react-native';
import Animated, { FadeIn, FadeOut, LinearTransition } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AvatarCarousel } from '@/components/AvatarCarousel';
import { Button } from '@/components/Button';
import { GlassFill } from '@/components/Glass';
import { Icon, type IconName } from '@/components/Icon';
import { Press } from '@/components/Press';
import { Segmented } from '@/components/Segmented';
import { T } from '@/components/T';
import { Toggle } from '@/components/Toggle';
import { handOff, Tray } from '@/components/Tray';
import { FEMALE, MALE, shuffled } from '@/data/avatars';
import { me } from '@/data/mock';
import { BackupTray, Words } from '@/flows/BackupTray';
import { Avatar, Face } from '@/flows/SendFlow';
import { personLabel, usePeople } from '@/people';
import { networkNamed } from '@/data/networks';
import { NetworkList } from '@/flows/NetworkTray';
import { useAuth } from '@/auth/Auth';
import { useSession, type Prefs } from '@/session';
import { PREVIEW_MONEY } from '@/data/mode';
import { allowNotifications, notificationsAllowed } from '@/notify';
import { confirmWithBiometrics } from '@/security/biometrics';
import { ease, usePalette, useTheme, type Appearance } from '@/theme';

type Open = null | 'backup' | 'phrase' | 'face' | 'signout' | 'people' | 'network';

const LOCK: { value: Prefs['autoLock']; label: string }[] = [
  { value: 'now', label: 'At once' },
  { value: '1m', label: '1 min' },
  { value: '5m', label: '5 min' },
];

/** Settings: who you are, how the app locks, your backup, and how it looks. */
export default function Settings() {
  const p = usePalette();
  const insets = useSafeAreaInsets();
  const { appearance, setAppearance } = useTheme();
  const s = useSession();
  const auth = useAuth();
  const [open, setOpen] = useState<Open>(null);
  const [copied, setCopied] = useState(false);
  const people = usePeople();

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

  const back = () => (router.canGoBack() ? router.back() : router.replace('/'));

  return (
    <View style={{ flex: 1, backgroundColor: p.bg }}>
      <ScrollView contentContainerStyle={{ paddingTop: insets.top + 10, paddingBottom: insets.bottom + 40, paddingHorizontal: 22 }} showsVerticalScrollIndicator={false}>
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', height: 44 }}>
          <Press haptic="select" onPress={back} accessibilityLabel="Back" style={{ width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' }}>
            <GlassFill radius={20} interactive />
            <View>
              <Icon name="back" size={20} color={p.text} />
            </View>
          </Press>
          <T size={18} weight="bold">
            Settings
          </T>
          <View style={{ width: 40 }} />
        </View>

        <View style={{ alignItems: 'center', marginTop: 22 }}>
          <Press haptic="select" onPress={() => setOpen('face')} accessibilityLabel="Change your face">
            <Avatar name={me.name} size={76} source={s.avatar ?? undefined} />
            <View style={{ position: 'absolute', right: -2, bottom: -2, width: 28, height: 28, borderRadius: 14, backgroundColor: p.bg, alignItems: 'center', justifyContent: 'center' }}>
              <View style={{ width: 24, height: 24, borderRadius: 12, backgroundColor: p.ink, alignItems: 'center', justifyContent: 'center' }}>
                <Icon name="exchange" size={13} color={p.onInk} />
              </View>
            </View>
          </Press>
          <T size={20} weight="bold" style={{ marginTop: 12 }}>
            @{me.name}
          </T>
          {PREVIEW_MONEY ? null : (
          <Press
            haptic="select"
            onPress={async () => {
              await Clipboard.setStringAsync(me.address);
              Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
              setCopied(true);
            }}
            accessibilityLabel="Copy your private address"
            style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 4, paddingVertical: 4, paddingHorizontal: 8 }}>
            <T size={14} tone="soft">
              {copied ? 'Copied' : `${me.address.slice(0, 10)}…${me.address.slice(-6)}`}
            </T>
            <Icon name={copied ? 'check' : 'copy'} size={14} color={p.textSoft} />
          </Press>
          )}
        </View>

        <Section title="Security">
          <Row icon="scan" title="Face ID" sub="To open the app and to send" right={<Toggle label="Face ID" value={s.prefs.faceId} onChange={(v) => s.setPref('faceId', v)} />} />
          {s.prefs.faceId ? (
            <Animated.View entering={FadeIn.duration(220)} style={{ paddingVertical: 12, borderTopWidth: 1, borderTopColor: p.line, gap: 10 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
                <Badge icon="lock" />
                <T size={16} style={{ flex: 1 }}>
                  Lock again
                </T>
              </View>
              <Segmented<Prefs['autoLock']> onCard value={s.prefs.autoLock} onChange={(v) => s.setPref('autoLock', v)} options={LOCK} />
            </Animated.View>
          ) : null}
          <Row icon="eyeOff" title="Hide amounts on open" sub="Tap the eye to show them" right={<Toggle label="Hide amounts on open" value={s.prefs.hideOnOpen} onChange={(v) => s.setPref('hideOnOpen', v)} />} last />
        </Section>

        <Section title="Payments">
          <Row
            icon="person"
            title="People"
            sub={people.saved.length ? `${people.saved.length} saved` : 'No one saved yet'}
            onPress={() => setOpen('people')}
          />
          <Row icon="globe" title="Default network" sub={networkNamed(s.prefs.defaultNetwork).name} onPress={() => setOpen('network')} last />
        </Section>

        <Section title="Backup">
          {auth.live ? (
            <Row icon="key" title="Backup" sub="Your sign-in brings it back on any phone" right={<Done />} last />
          ) : (
            <>
              <Row
                icon="key"
                title="Backup"
                sub={s.backedUp ? 'On. A lost phone loses nothing.' : 'Not yet. Takes a few seconds.'}
                right={s.backedUp ? <Done /> : undefined}
                onPress={s.backedUp ? undefined : () => setOpen('backup')}
              />
              <Row icon="words" title="Recovery phrase" sub="12 words, only on this phone" onPress={() => setOpen('phrase')} last />
            </>
          )}
        </Section>

        <Section title="Notifications">
          <Row icon="bell" title="Payments in" sub="Never says how much" right={<Toggle
                label="Payment notifications"
                value={s.prefs.notify}
                onChange={async (v) => {
                  // Turning it on asks the phone; if the phone says no, it stays off.
                  if (v && Platform.OS !== 'web' && !(await allowNotifications())) return;
                  s.setPref('notify', v);
                }}
              />} last={Platform.OS !== 'ios'} />
          {Platform.OS === 'ios' ? <Row icon="phone" title="Live Activities" sub="Money arriving, on the Lock Screen" onPress={() => router.push('/live')} last /> : null}
        </Section>

        <Section title="Appearance">
          <View style={{ paddingVertical: 12 }}>
            <Segmented<Appearance>
              onCard
              value={appearance}
              onChange={setAppearance}
              options={[
                { value: 'system', label: 'System' },
                { value: 'light', label: 'Light' },
                { value: 'dark', label: 'Dark' },
              ]}
            />
          </View>
        </Section>

        <Section title="About">
          <Row icon="help" title="Help" sub="Guides and answers" onPress={() => Linking.openURL('https://gloam.trade/docs')} />
          <Row icon="lock" title="Security" sub="How your money stays private" onPress={() => Linking.openURL('https://gloam.trade/security')} />
          <Row icon="doc" title="Terms" onPress={() => Linking.openURL('https://gloam.trade/terms')} />
          <Row icon="doc" title="Privacy" onPress={() => Linking.openURL('https://gloam.trade/privacy')} last />
        </Section>

        <T size={12} tone="faint" style={{ marginTop: 14, paddingHorizontal: 4 }}>
          Payroll, swaps and partner tools live on gloam.trade. Version 0.1.0.
        </T>

        <View style={{ marginTop: 18 }}>
          <Button label="Sign out" kind="secondary" onPress={() => setOpen('signout')} />
        </View>
      </ScrollView>

      {open === 'backup' ? <BackupTray onClose={() => setOpen(null)} /> : null}
      {open === 'phrase' ? <PhraseTray faceId={s.prefs.faceId} onClose={() => setOpen(null)} /> : null}
      {open === 'face' ? <FaceTray onClose={() => setOpen(null)} /> : null}
      {open === 'people' ? <PeopleTray onClose={() => setOpen(null)} /> : null}
      {open === 'network' ? (
        <Tray title="Default network" stepKey="network" onClose={() => setOpen(null)}>
          <NetworkList
            value={networkNamed(s.prefs.defaultNetwork).name}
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

function Section({ title, children }: { title: string; children: ReactNode }) {
  const p = usePalette();
  return (
    <View style={{ marginTop: 26 }}>
      <T size={14} weight="medium" tone="soft" style={{ marginBottom: 8, paddingHorizontal: 4 }}>
        {title}
      </T>
      <View style={{ borderRadius: 22, backgroundColor: p.surface, paddingHorizontal: 14 }}>{children}</View>
    </View>
  );
}

function Badge({ icon }: { icon: IconName }) {
  const p = usePalette();
  return (
    <View style={{ width: 36, height: 36, borderRadius: 18, backgroundColor: p.surfaceRaised, alignItems: 'center', justifyContent: 'center' }}>
      <Icon name={icon} size={18} color={p.text} />
    </View>
  );
}

function Done() {
  const p = usePalette();
  return (
    <View style={{ width: 24, height: 24, borderRadius: 12, backgroundColor: p.seal, alignItems: 'center', justifyContent: 'center' }}>
      <Icon name="check" size={14} color="#FFFFFF" />
    </View>
  );
}

function Row({ icon, title, sub, right, onPress, last }: { icon: IconName; title: string; sub?: string; right?: ReactNode; onPress?: () => void; last?: boolean }) {
  const p = usePalette();
  const body = (
    <>
      <Badge icon={icon} />
      <View style={{ flex: 1, gap: 2 }}>
        <T size={16}>{title}</T>
        {sub ? (
          <T size={14} tone="soft">
            {sub}
          </T>
        ) : null}
      </View>
      {right ?? (onPress ? <Icon name="chevron" size={16} color={p.textFaint} /> : null)}
    </>
  );
  const style = { flexDirection: 'row' as const, alignItems: 'center' as const, gap: 14, paddingVertical: 12, borderBottomWidth: last ? 0 : 1, borderBottomColor: p.line };
  return onPress ? (
    <Press haptic="select" scaleTo={0.985} onPress={onPress} accessibilityLabel={title} style={style}>
      {body}
    </Press>
  ) : (
    <View style={style}>{body}</View>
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
          label={faceId ? 'Show with Face ID' : 'Show my words'}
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
