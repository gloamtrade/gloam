import * as Haptics from 'expo-haptics';
import { Image } from 'expo-image';
import { router } from 'expo-router';
import { useCallback, useEffect, useRef, useState, type ComponentRef } from 'react';
import { Platform, TextInput, View } from 'react-native';
import { PASSKEY_HOME } from '@/data/platform';
import Animated, { FadeIn, FadeInDown } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AvatarCarousel } from '@/components/AvatarCarousel';
import { AppleLogo, GoogleLogo } from '@/components/Brands';
import { Button } from '@/components/Button';
import { FreeInput } from '@/components/FreeInput';
import { Glow } from '@/components/Glow';
import { Intro } from '@/components/Intro';
import { Segmented } from '@/components/Segmented';
import { FEMALE, MALE, shuffled } from '@/data/avatars';
import { PRIVATE_NETWORKS } from '@/data/networks';
import { Icon, type IconName } from '@/components/Icon';
import { DotMatrix } from '@/components/Loaders';
import { Mark } from '@/components/Mark';
import { PasteButton } from '@/components/PasteButton';
import { Press } from '@/components/Press';
import { Seal } from '@/components/Sealing';
import { T } from '@/components/T';
import { Tray } from '@/components/Tray';
import { useAuth } from '@/auth/Auth';
import { METHODS } from '@/auth/config';
import { testContactBlocked } from '@/auth/testContacts';
import { PREVIEW_MONEY } from '@/data/mode';
import { authMessage } from '@/auth/types';
import { whilePrompting } from '@/security/prompting';
import { useSession } from '@/session';
import { font, usePalette } from '@/theme';

type Step =
  | 'start'
  | 'email'
  | 'code'
  | 'creating'
  | 'look'
  | 'backup'
  | 'saving'
  | 'words'
  | 'saved'
  | 'import'
  | 'phrase'
  | 'connect'
  | 'finding'
  | 'existing';

type Backup = 'passkey' | 'email' | 'phrase';

/**
 * A rough shape check before Continue lights up: 12 or 24 words, or one key
 * (64 hex characters for EVM, with or without 0x, or a base58 Solana key).
 */
function secretLooksRight(text: string, kind: 'words' | 'key'): boolean {
  const t = text.trim();
  if (kind === 'words') {
    const n = t.split(/\s+/).filter(Boolean).length;
    return n === 12 || n === 24;
  }
  return /^(0x)?[0-9a-fA-F]{64}$/.test(t) || /^[1-9A-HJ-NP-Za-km-z]{86,90}$/.test(t);
}

/** Wallets people bring, with their own logos. */
const WALLETS: { name: string; logo: number | null }[] = [
  { name: 'MetaMask', logo: require('../../assets/wallets/metamask.svg') },
  { name: 'Coinbase Wallet', logo: require('../../assets/wallets/coinbase.svg') },
  { name: 'OKX Wallet', logo: require('../../assets/wallets/okx.png') },
  { name: 'Trust Wallet', logo: require('../../assets/wallets/trust.png') },
  { name: 'Another wallet', logo: null },
];

const WORDS = ['orbit', 'linen', 'quiet', 'harbor', 'velvet', 'ember', 'cobalt', 'meadow', 'signal', 'pocket', 'lantern', 'thistle'];

/**
 * First run. Make a wallet in one tap with Apple, Google or email (a Turnkey
 * wallet that only you can use, never held by Gloam), back it up, and land home.
 * People leaving an exchange or another wallet can bring theirs instead.
 */
export default function Welcome() {
  const p = usePalette();
  const insets = useSafeAreaInsets();
  const { finish, introSeen, seeIntro, setAvatar } = useSession();
  const [gender, setGender] = useState<'male' | 'female'>('male');
  const [lineup, setLineup] = useState<number[]>(() => shuffled(MALE));
  const [deal, setDeal] = useState(0);
  const [face, setFace] = useState<number | null>(null);
  const endIntro = useCallback(() => seeIntro(), [seeIntro]);
  const [step, setStep] = useState<Step>('start');
  const [via, setVia] = useState<'Apple' | 'Google' | 'email'>('Apple');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [backup, setBackup] = useState<Backup>('passkey');
  const [phrase, setPhrase] = useState('');
  /** What the import screen asks for: the words or a single private key. */
  const [secretKind, setSecretKind] = useState<'words' | 'key'>('words');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const auth = useAuth();
  const emailOk = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());

  const social = async (which: 'Apple' | 'Google') => {
    if (auth.live && !(which === 'Apple' ? METHODS.apple : METHODS.google)) {
      setError(`${which} sign-in is coming soon. Use email for now.`);
      return;
    }
    setVia(which);
    setError(null);
    setStep('creating');
    try {
      await whilePrompting(() => (which === 'Apple' ? auth.apple() : auth.google()));
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setStep('look');
    } catch (e) {
      setStep('start');
      setError(authMessage(e));
    }
  };

  const sendCode = async () => {
    if (busy) return;
    if (!emailOk) {
      // The dimmed button still answers: say what it needs rather than doing nothing.
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
      setError('Enter your email address.');
      return;
    }
    if (auth.live && testContactBlocked(email)) {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
      setError('Use your own email address.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await auth.startEmail(email.trim().toLowerCase());
      setCode('');
      setStep('code');
    } catch (e) {
      setError(authMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const codeLength = auth.otp.length;
  const checkCode = async (c: string) => {
    if (c.length !== codeLength) return;
    setError(null);
    setStep('creating');
    try {
      await auth.finishEmail(c);
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setStep('look');
    } catch (e) {
      setCode('');
      setStep('code');
      setError(authMessage(e));
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
    }
  };

  const done = (fresh: boolean, backedUp: boolean) => {
    finish({ fresh, backedUp });
    router.replace('/');
  };

  // Timed steps stand in for the real work (making keys, saving a backup, scanning chains).
  useEffect(() => {
    const next: Partial<Record<Step, [Step | 'home' | 'home-import', number]>> = {
      saving: ['saved', 1800],
      finding: ['home-import', 2400],
    };
    const n = next[step];
    if (!n) return;
    const t = setTimeout(() => {
      if (n[0] === 'home-import') {
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        done(false, true);
      } else {
        setStep(n[0] as Step);
      }
    }, n[1]);
    return () => clearTimeout(t);
  }, [step]); // eslint-disable-line react-hooks/exhaustive-deps

  // With real sign-in, the account is the backup (email, Apple or Google brings it back); the sample phrase step is skipped.
  const afterFace = () => {
    if (auth.live) done(true, true);
    else setStep('backup');
  };

  const close = () => {
    setError(null);
    setStep('start');
  };
  const openSecret = (kind: 'words' | 'key') => {
    if (kind !== secretKind) setPhrase('');
    setSecretKind(kind);
    setStep('phrase');
  };

  // One tray for every step: it stays up and changes inside, instead of dropping and rising again.
  const sheet = () => {
    switch (step) {
      case 'email':
        return (
        <Tray title="Your email" stepKey="email" onClose={close}>
          <View style={{ paddingTop: 14, gap: 14 }}>
            <Field value={email} onChange={(v) => { setEmail(v); setError(null); }} label="Email" placeholder="name@email.com" keyboard="email-address" onSubmit={sendCode} />
            <T size={14} tone={error ? 'danger' : 'soft'}>
              {error ?? 'We send a code to sign you in. Your email never touches the chain.'}
            </T>
            <Button label={busy ? 'Sending' : 'Send code'} busy={busy} kind={emailOk ? 'primary' : 'secondary'} onPress={sendCode} />
          </View>
        </Tray>
        );
      case 'code':
        return (
        <Tray title="Enter the code" stepKey="code" onClose={close} onBack={() => setStep('email')}>
          <View style={{ paddingTop: 14, gap: 14 }}>
            <T size={14} tone={error ? 'danger' : 'soft'}>
              {error ?? `Sent to ${email.trim()}`}
            </T>
            <CodeBoxes
              value={code}
              length={codeLength}
              letters={auth.otp.letters}
              onChange={(v) => {
                setCode(v);
                if (v.length === codeLength) checkCode(v);
              }}
            />
            <View style={{ flexDirection: 'row', gap: 10 }}>
              <Button label={busy ? 'Sending' : 'New code'} busy={busy} kind="secondary" flex onPress={sendCode} />
              <Button label="Continue" kind={code.length === codeLength ? 'primary' : 'secondary'} flex onPress={() => checkCode(code)} />
            </View>
          </View>
        </Tray>
        );
      case 'creating':
        return (
        <Tray title="" stepKey="creating" onClose={close} locked>
          <Working title="Opening your wallet" sub={via === 'email' ? 'Only you can use it, not even Gloam' : `Finish with ${via}, then it opens. Only you can use it.`} />
        </Tray>
        );
      case 'look':
        return (
        <Tray
          title="Pick your face"
          stepKey="look"
          onClose={() => {
            setAvatar(face ?? lineup[0]);
            afterFace();
          }}>
          <View style={{ paddingTop: 14, alignItems: 'center' }}>
            <View style={{ alignSelf: 'stretch' }}>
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
            </View>
            <Animated.View key={`${gender}-${deal}`} entering={FadeIn.duration(320)} style={{ alignSelf: 'stretch', marginTop: 20, marginHorizontal: -22 }}>
              <AvatarCarousel faces={lineup} onChange={setFace} />
            </Animated.View>
            <T size={14} tone="soft" style={{ marginTop: 14 }}>
              Swipe to pick. Blindfolded, like your money.
            </T>
            <View style={{ flexDirection: 'row', gap: 10, alignSelf: 'stretch', marginTop: 20 }}>
              <Button
                label="Shuffle"
                kind="secondary"
                icon="exchange"
                flex
                onPress={() => {
                  const next = shuffled(gender === 'male' ? MALE : FEMALE);
                  setLineup(next);
                  setFace(next[0]);
                  setDeal((d) => d + 1);
                }}
              />
              <Button
                label="Use this"
                flex
                onPress={() => {
                  setAvatar(face ?? lineup[0]);
                  afterFace();
                }}
              />
            </View>
          </View>
        </Tray>
        );
      case 'backup':
        return (
        <Tray title="Back it up" stepKey="backup" onClose={() => done(true, false)}>
          <View style={{ paddingTop: 10, gap: 10 }}>
            <T size={14} tone="soft" style={{ marginBottom: 4 }}>
              So a lost phone never means lost money.
            </T>
            <Choice icon="key" title="Passkey" sub={`Saved to ${PASSKEY_HOME} on this phone`} picked={backup === 'passkey'} tag="Recommended" onPress={() => setBackup('passkey')} />
            <Choice icon="mail" title="Email backup" sub="Encrypted, only you can open it" picked={backup === 'email'} onPress={() => setBackup('email')} />
            <Choice icon="words" title="Recovery phrase" sub="12 words you write down" picked={backup === 'phrase'} onPress={() => setBackup('phrase')} />
            <View style={{ marginTop: 6 }}>
              <Button label="Back up now" onPress={() => setStep(backup === 'phrase' ? 'words' : 'saving')} />
            </View>
            <Press haptic="select" onPress={() => done(true, false)} style={{ alignSelf: 'center', paddingVertical: 8 }}>
              <T size={14} tone="soft">
                Later
              </T>
            </Press>
          </View>
        </Tray>
        );
      case 'words':
        return (
        <Tray title="Your recovery phrase" stepKey="words" onClose={close} onBack={() => setStep('backup')}>
          <View style={{ paddingTop: 12 }}>
            <T size={14} tone="soft">
              Write these down in order. Anyone with them can take your money.
            </T>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', marginTop: 16, rowGap: 8, columnGap: 8 }}>
              {WORDS.map((w, i) => (
                <Animated.View key={w} entering={FadeIn.delay(i * 40)} style={{ width: '31.5%', flexDirection: 'row', gap: 6, alignItems: 'center', paddingVertical: 11, paddingHorizontal: 10, borderRadius: 14, backgroundColor: p.surface }}>
                  <T size={12} tone="faint">
                    {i + 1}
                  </T>
                  <T size={16} weight="medium">
                    {w}
                  </T>
                </Animated.View>
              ))}
            </View>
            <View style={{ marginTop: 18 }}>
              <Button label="I wrote them down" onPress={() => setStep('saved')} />
            </View>
          </View>
        </Tray>
        );
      case 'saving':
        return (
        <Tray title="" stepKey="saving" onClose={close} locked>
          <Working title={backup === 'passkey' ? 'Saving your passkey' : 'Sealing your backup'} sub={backup === 'passkey' ? `To your ${PASSKEY_HOME}` : 'Encrypted before it leaves this phone'} />
        </Tray>
        );
      case 'saved':
        return (
        <Tray bare stepKey="saved" onClose={() => done(true, true)}>
          <View style={{ alignItems: 'center', paddingVertical: 22, gap: 16 }}>
            <Seal done />
            <View style={{ alignItems: 'center', gap: 4 }}>
              <T size={20} weight="bold">
                {"You're backed up"}
              </T>
              <T size={14} tone="soft">
                {backup === 'passkey' ? 'Your passkey brings it all back' : backup === 'email' ? 'Your email and this passkey bring it back' : 'Your 12 words bring it all back'}
              </T>
            </View>
          </View>
          <Button label="Go to my wallet" onPress={() => done(true, true)} />
        </Tray>
        );
      case 'import':
        return (
        <Tray title="Bring your wallet" stepKey="import" onClose={close}>
          <View style={{ paddingTop: 12, gap: 10 }}>
            <Choice icon="words" title="Recovery phrase" sub="12 or 24 words" onPress={() => openSecret('words')} />
            <Choice icon="key" title="Private key" sub="From any EVM or Solana wallet" onPress={() => openSecret('key')} />
            <Choice icon="wallet" title="Connect a wallet" sub="MetaMask, OKX and more" onPress={() => setStep('connect')} />
          </View>
        </Tray>
        );
      case 'phrase': {
        const isKey = secretKind === 'key';
        const ready = secretLooksRight(phrase, secretKind);
        return (
        <Tray title={isKey ? 'Private key' : 'Recovery phrase'} stepKey={`phrase-${secretKind}`} onClose={close} onBack={() => setStep('import')}>
          <View style={{ paddingTop: 14, gap: 14 }}>
            <FreeInput
              text={phrase}
              onChangeText={setPhrase}
              placeholder={isKey ? 'Paste your private key' : 'Type or paste your words'}
              accessibilityLabel={isKey ? 'Private key' : 'Recovery phrase'}
              placeholderTextColor={p.textFaint}
              multiline
              autoCapitalize="none"
              autoCorrect={false}
              spellCheck={false}
              autoComplete="off"
              importantForAutofill="no"
              secureTextEntry={false}
              style={{ minHeight: 120, borderRadius: 16, backgroundColor: p.surface, padding: 16, fontFamily: font.regular, fontSize: 16, color: p.text, textAlignVertical: 'top' }}
            />
            <T size={14} tone="soft">
              {isKey ? 'Your key stays on this phone. Gloam never sees it.' : 'Your words stay on this phone. Gloam never sees them.'}
            </T>
            <View style={{ flexDirection: 'row', gap: 10 }}>
              <PasteButton look="button" onText={setPhrase} />
              <View style={{ flex: 1 }}>
                <Button label="Continue" kind={ready ? 'primary' : 'secondary'} onPress={() => ready && setStep('finding')} />
              </View>
            </View>
          </View>
        </Tray>
        );
      }
      case 'connect':
        return (
        <Tray title="Connect a wallet" stepKey="connect" onClose={close} onBack={() => setStep('import')}>
          <View style={{ paddingTop: 12, gap: 10 }}>
            {WALLETS.map((w) => (
              <Press
                key={w.name}
                haptic="select"
                onPress={() => setStep('finding')}
                accessibilityLabel={w.name}
                style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12, paddingHorizontal: 14, borderRadius: 16, backgroundColor: p.surface }}>
                {w.logo ? (
                  <Image source={w.logo} style={{ width: 32, height: 32, borderRadius: 9 }} contentFit="contain" />
                ) : (
                  <View style={{ width: 32, height: 32, borderRadius: 9, backgroundColor: p.surfaceRaised, alignItems: 'center', justifyContent: 'center' }}>
                    <Icon name="wallet" size={17} color={p.text} />
                  </View>
                )}
                <T size={16} weight="medium" style={{ flex: 1 }}>
                  {w.name}
                </T>
                <Icon name="chevron" size={16} color={p.textFaint} />
              </Press>
            ))}
          </View>
        </Tray>
        );
      case 'existing':
        return (
        <Tray title="Already on Gloam?" stepKey="existing" onClose={close}>
          <View style={{ paddingTop: 10, gap: 12 }}>
            <T size={14} tone="soft">
              Sign in the way you do on gloam.trade. Your wallet and private balance come back with it.
            </T>
            <View style={{ gap: 10, marginTop: 4 }}>
              <SignInButtons
                quiet
                onSocial={social}
                onEmail={() => {
                  setVia('email');
                  setStep('email');
                }}
              />
            </View>
          </View>
        </Tray>
        );
      case 'finding':
        return (
        <Tray title="" stepKey="finding" onClose={close} locked>
          <Working title="Finding your money" sub={`Looking across all ${PRIVATE_NETWORKS.length} networks`} />
        </Tray>
        );
      default:
        return null;
    }
  };


  return (
    <View style={{ flex: 1, backgroundColor: p.bg, paddingTop: insets.top + 12, paddingBottom: Math.max(insets.bottom, 16), paddingHorizontal: 22 }}>
      <Glow height={640} strength={1.2} />
      <Mark size={30} ink={p.ink} paper={p.bg} />

      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
        <DotMatrix size={210} n={9} tone="seal" period={2800} />
      </View>

      <Animated.View entering={FadeInDown.delay(100).duration(500)}>
        <T size={32} weight="bold" tight style={{ letterSpacing: -1.1 }}>
          {'Private money\non public chains.'}
        </T>
        <T size={16} tone="soft" style={{ marginTop: 12, marginBottom: 28 }}>
          A multichain, self-custodial privacy wallet. Only you hold the keys.
        </T>
      </Animated.View>

      <Animated.View entering={FadeInDown.delay(180).duration(500)} style={{ gap: 10 }}>
        {/* One column, every way in the same size, so Apple's sign-in is as prominent as the
            others. Each phone's own sign-in leads: Apple on iPhone, Google on Android. */}
        <SignInButtons onSocial={social} onEmail={() => {
          setVia('email');
          setError(null);
          setStep('email');
        }} />
        {error && step === 'start' ? (
          <Animated.View entering={FadeIn.duration(200)}>
            <T size={14} tone="danger" announce style={{ textAlign: 'center' }}>
              {error}
            </T>
          </Animated.View>
        ) : null}
        {/* A quiet way back in, not a fourth button. With real sign-in it re-opens an
            existing Gloam account; bringing a phrase or key is the sample flow only. */}
        <Press
          haptic="select"
          accessibilityLabel={auth.live ? 'Already on Gloam? Sign in' : 'I have a wallet'}
          onPress={() => {
            setError(null);
            setStep(auth.live || PREVIEW_MONEY ? 'existing' : 'import');
          }}
          style={{ alignSelf: 'center', paddingVertical: 12, paddingHorizontal: 16 }}>
          <T size={15} tone="soft">
            {auth.live ? 'Already on Gloam? ' : ''}
            <T size={15} weight="medium">
              {auth.live ? 'Sign in' : 'I have a wallet'}
            </T>
          </T>
        </Press>
      </Animated.View>

      {sheet()}
      {!introSeen ? <Intro onDone={endIntro} /> : null}
    </View>
  );
}

/** Apple, Google and email, stacked full width. The phone's own sign-in leads unless `quiet`. */
function SignInButtons({ onSocial, onEmail, quiet }: { onSocial: (which: 'Apple' | 'Google') => void; onEmail: () => void; quiet?: boolean }) {
  const p = usePalette();
  const { live } = useAuth();
  // A real build shows only the ways in that work on this phone: Apple on Android waits for its Services ID.
  const order = (Platform.OS === 'android' ? (['Google', 'Apple'] as const) : (['Apple', 'Google'] as const)).filter(
    (which) => !live || (which === 'Apple' ? METHODS.apple : METHODS.google),
  );
  return (
    <>
      {order.map((which, i) => {
        const lead = i === 0 && !quiet;
        return (
          <Button
            key={which}
            label={`Continue with ${which}`}
            kind={lead ? 'primary' : 'secondary'}
            leading={which === 'Apple' ? <AppleLogo size={18} color={lead ? p.onInk : p.text} /> : <GoogleLogo size={17} />}
            onPress={() => onSocial(which)}
          />
        );
      })}
      <Button label="Continue with email" kind="secondary" icon="mail" onPress={onEmail} />
    </>
  );
}

function Working({ title, sub }: { title: string; sub: string }) {
  return (
    <View style={{ alignItems: 'center', paddingVertical: 26, gap: 18 }}>
      <DotMatrix size={84} />
      <View style={{ alignItems: 'center', gap: 4 }}>
        <T size={20} weight="bold">
          {title}
        </T>
        <T size={14} tone="soft" style={{ textAlign: 'center' }}>
          {sub}
        </T>
      </View>
    </View>
  );
}

function Choice({ icon, title, sub, onPress, picked, tag }: { icon: IconName; title: string; sub: string; onPress: () => void; picked?: boolean; tag?: string }) {
  const p = usePalette();
  return (
    <Press
      haptic="select"
      onPress={onPress}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 14,
        padding: 14,
        borderRadius: 20,
        backgroundColor: p.surface,
        borderWidth: 1.5,
        borderColor: picked ? p.ink : p.surface,
      }}>
      <View style={{ width: 42, height: 42, borderRadius: 21, backgroundColor: p.surfaceRaised, alignItems: 'center', justifyContent: 'center' }}>
        <Icon name={icon} size={21} color={p.text} />
      </View>
      <View style={{ flex: 1 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <T size={16} weight="medium">
            {title}
          </T>
          {tag ? (
            <View style={{ paddingHorizontal: 8, paddingVertical: 2, borderRadius: 8, backgroundColor: p.ink }}>
              <T size={12} weight="medium" tone="onInk">
                {tag}
              </T>
            </View>
          ) : null}
        </View>
        <T size={14} tone="soft">
          {sub}
        </T>
      </View>
      {picked === undefined ? <Icon name="chevron" size={16} color={p.textFaint} /> : null}
    </Press>
  );
}

/** Focus once the tray has risen: autoFocus alone can fire before the field is on screen. */
function useFocusSoon() {
  const ref = useRef<ComponentRef<typeof TextInput>>(null);
  useEffect(() => {
    const t = setTimeout(() => ref.current?.focus(), 380);
    return () => clearTimeout(t);
  }, []);
  return ref;
}

function Field({ value, onChange, label, placeholder, keyboard, onSubmit }: { value: string; onChange: (v: string) => void; label: string; placeholder: string; keyboard?: 'email-address' | 'default'; onSubmit?: () => void }) {
  const p = usePalette();
  const ref = useFocusSoon();
  return (
    <TextInput
      maxFontSizeMultiplier={1.5}
      ref={ref}
      value={value}
      onChangeText={onChange}
      placeholder={placeholder}
      placeholderTextColor={p.textFaint}
      autoCapitalize="none"
      autoCorrect={false}
      keyboardType={keyboard}
      autoFocus
      returnKeyType="send"
      onSubmitEditing={onSubmit}
      textContentType={keyboard === 'email-address' ? 'emailAddress' : undefined}
      autoComplete={keyboard === 'email-address' ? 'email' : undefined}
      accessibilityLabel={label}
      style={{ height: 52, borderRadius: 16, backgroundColor: p.surface, paddingHorizontal: 16, fontFamily: font.regular, fontSize: 16, color: p.text }}
    />
  );
}

/** Six boxes over one hidden field, so the system can fill the code from a text. */
function CodeBoxes({ value, onChange, length = 6, letters = false }: { value: string; onChange: (v: string) => void; length?: number; letters?: boolean }) {
  const p = usePalette();
  const ref = useFocusSoon();
  return (
    <View>
      <View style={{ flexDirection: 'row', gap: 8 }} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        {Array.from({ length }).map((_, i) => (
          <View key={i} style={{ flex: 1, height: 54, borderRadius: 15, backgroundColor: p.surface, alignItems: 'center', justifyContent: 'center', borderWidth: 1.5, borderColor: i === value.length ? p.ink : p.surface }}>
            <T size={20} weight="medium">
              {value[i] ?? ''}
            </T>
          </View>
        ))}
      </View>
      <TextInput
        maxFontSizeMultiplier={1.5}
        ref={ref}
        value={value}
        onChangeText={(v) => onChange((letters ? v.normalize('NFKC').replace(/[^a-zA-Z0-9]/g, '').toUpperCase() : v.normalize('NFKC').replace(/\D/g, '')).slice(0, length))}
        keyboardType={letters ? 'default' : 'number-pad'}
        autoCapitalize={letters ? 'characters' : 'none'}
        autoCorrect={false}
        textContentType="oneTimeCode"
        autoComplete="one-time-code"
        accessibilityLabel={`Code, ${length} ${letters ? 'characters' : 'digits'}`}
        autoFocus
        style={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, opacity: 0.02, color: 'transparent' }}
      />
    </View>
  );
}
