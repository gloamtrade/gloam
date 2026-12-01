import './polyfills.native';

import {
  AuthState,
  OtpType,
  TurnkeyProvider,
  useTurnkey,
  WalletSource,
  type TurnkeyCallbacks,
  type TurnkeyProviderConfig,
  type Wallet,
} from '@turnkey/react-native-wallet-kit';
import { useMemo, useRef, type Context, type ReactNode } from 'react';

import { TURNKEY } from './config';
import type { AuthApi } from './types';

/** The same wallet name and account the web app looks for (oldest embedded wallet with an Ethereum account). */
const WALLET_NAME = 'Gloam wallet';
const ETHEREUM = {
  curve: 'CURVE_SECP256K1',
  pathFormat: 'PATH_FORMAT_BIP32',
  path: "m/44'/60'/0'/0/0",
  addressFormat: 'ADDRESS_FORMAT_ETHEREUM',
} as const;

const newWallet = { customWallet: { walletName: WALLET_NAME, walletAccounts: [ETHEREUM] } };

const CONFIG: TurnkeyProviderConfig = {
  organizationId: TURNKEY.organizationId,
  authProxyConfigId: TURNKEY.authProxyConfigId,
  passkeyConfig: { rpId: TURNKEY.rpId },
  auth: {
    otp: { email: true },
    passkey: true,
    oauth: {
      appScheme: TURNKEY.appScheme,
      ...(TURNKEY.googleWebClientId ? { google: { primaryClientId: { webClientId: TURNKEY.googleWebClientId } } } : {}),
      apple: { primaryClientId: { iosBundleId: TURNKEY.iosBundleId, ...(TURNKEY.appleServicesId ? { serviceId: TURNKEY.appleServicesId } : {}) } },
    },
    // A new person gets their Gloam wallet in the same step that makes their account.
    createSuborgParams: { emailOtpAuth: newWallet, oauth: newWallet, passkeyAuth: newWallet },
    autoRefreshSession: true,
  },
};

const CALLBACKS: TurnkeyCallbacks = {
  onError: (error) => console.warn('[Gloam] Turnkey:', error),
};

/** The Gloam wallet's address: the oldest embedded wallet with an Ethereum account, as on the web. */
function gloamAddress(wallets: Wallet[]): string | null {
  const embedded = wallets
    .filter((w) => w.source === WalletSource.Embedded)
    .map((w) => ({ w, acct: w.accounts.find((a) => a.addressFormat === 'ADDRESS_FORMAT_ETHEREUM') }))
    .filter((x) => x.acct?.address);
  embedded.sort((a, b) => Number(a.w.createdAt?.seconds ?? 0) - Number(b.w.createdAt?.seconds ?? 0));
  return embedded[0]?.acct?.address ?? null;
}

function Bridge({ ctx, children }: { ctx: Context<AuthApi>; children: ReactNode }) {
  const tk = useTurnkey();
  const otp = useRef<{ otpId: string; bundle: string; email: string } | null>(null);

  const api = useMemo<AuthApi>(() => {
    // Someone who signed up on the web before making a wallet gets one here.
    const ensureWallet = async () => {
      const wallets = await tk.refreshWallets();
      if (gloamAddress(wallets)) return;
      await tk.createWallet({ walletName: WALLET_NAME, accounts: [ETHEREUM] });
      await tk.refreshWallets();
    };
    return {
      live: true,
      address: tk.authState === AuthState.Authenticated ? gloamAddress(tk.wallets) : null,
      startEmail: async (email) => {
        const r = await tk.initOtp({ otpType: OtpType.Email, contact: email });
        otp.current = { otpId: r.otpId, bundle: r.otpEncryptionTargetBundle, email };
      },
      finishEmail: async (code) => {
        const o = otp.current;
        if (!o) throw new Error('No code was sent');
        await tk.completeOtp({ otpId: o.otpId, otpCode: code, otpEncryptionTargetBundle: o.bundle, contact: o.email, otpType: OtpType.Email });
        otp.current = null;
        await ensureWallet();
      },
      apple: async () => {
        await tk.handleAppleOauth();
        await ensureWallet();
      },
      google: async () => {
        await tk.handleGoogleOauth();
        await ensureWallet();
      },
      signOut: async () => {
        await tk.logout();
      },
    };
  }, [tk]);

  return <ctx.Provider value={api}>{children}</ctx.Provider>;
}

/** Turnkey's provider with Gloam's sign-in on top. Only loaded in a real build with ids set. */
export function TurnkeyAuth({ ctx, children }: { ctx: Context<AuthApi>; children: ReactNode }) {
  return (
    <TurnkeyProvider config={CONFIG} callbacks={CALLBACKS}>
      <Bridge ctx={ctx}>{children}</Bridge>
    </TurnkeyProvider>
  );
}
