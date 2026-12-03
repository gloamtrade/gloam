import './polyfills.native';

import {
  AuthState,
  ClientState,
  OtpType,
  TurnkeyProvider,
  useTurnkey,
  WalletSource,
  type TurnkeyCallbacks,
  type TurnkeyProviderConfig,
  type Wallet,
} from '@turnkey/react-native-wallet-kit';

import { useMemo, useRef, type Context, type ReactNode } from 'react';

import { GasNotSent, sendSponsored, sponsorRefusedText, type SponsorClient } from '@/money/gasStation';

import { TURNKEY } from './config';
import { testContactBlocked } from './testContacts';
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

/** The Gloam wallet's Ethereum account: the oldest embedded wallet with one, as on the web. */
function gloamAccount(wallets: Wallet[]) {
  const embedded = wallets
    .filter((w) => w.source === WalletSource.Embedded)
    .map((w) => ({ w, acct: w.accounts.find((a) => a.addressFormat === 'ADDRESS_FORMAT_ETHEREUM') }))
    .filter((x) => x.acct?.address);
  // Oldest first; a wallet with no creation time goes last, the same order as the web.
  const when = (x: (typeof embedded)[number]) => (x.w.createdAt?.seconds ? Number(x.w.createdAt.seconds) : Number.POSITIVE_INFINITY);
  embedded.sort((a, b) => when(a) - when(b));
  return embedded[0]?.acct ?? null;
}

function gloamAddress(wallets: Wallet[]): string | null {
  return gloamAccount(wallets)?.address ?? null;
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
    const signedIn = tk.authState === AuthState.Authenticated;
    const proxyOtp = tk.config?.auth?.otp;
    const length = Number(proxyOtp?.length);
    return {
      live: true,
      address: signedIn ? gloamAddress(tk.wallets) : null,
      otp: { length: Number.isInteger(length) && length >= 4 && length <= 12 ? length : 6, letters: proxyOtp?.alphanumeric === true },
      signedIn: tk.clientState === ClientState.Ready ? signedIn : null,
      startEmail: async (email) => {
        if (testContactBlocked(email)) throw new Error('Test contact email refused');
        const r = await tk.initOtp({ otpType: OtpType.Email, contact: email });
        otp.current = { otpId: r.otpId, bundle: r.otpEncryptionTargetBundle, email };
      },
      finishEmail: async (code) => {
        const o = otp.current;
        // The code already worked but making the wallet failed: just finish the wallet.
        if (!o && signedIn) {
          await ensureWallet();
          return;
        }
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
      signMessage: signedIn
        ? async (message) => {
            const walletAccount = gloamAccount(tk.wallets);
            if (!walletAccount) throw new Error('No Gloam wallet');
            const sig = await tk.signMessage({ message, walletAccount, addEthereumPrefix: true });
            return { r: sig.r, s: sig.s };
          }
        : null,
      sendTransaction: signedIn
        ? async ({ unsignedTransaction, rpcUrl }) => {
            const walletAccount = gloamAccount(tk.wallets);
            if (!walletAccount) throw new Error('No Gloam wallet');
            const hash = await tk.signAndSendTransaction({ unsignedTransaction, transactionType: 'TRANSACTION_TYPE_ETHEREUM', walletAccount, rpcUrl });
            return hash as `0x${string}`;
          }
        : null,
      deleteAccount: signedIn
        ? async () => {
            const organizationId = tk.session?.organizationId;
            // Only ever the person's own sub-organization, never Gloam's parent organization.
            if (!organizationId || organizationId === TURNKEY.organizationId) throw new Error('No account session to delete');
            // Nothing is exported first: the wallet was checked empty, and its keys go with the account.
            await tk.deleteSubOrganization({ organizationId, deleteWithoutExport: true });
            // The session's key on the phone goes too; the account behind it is already gone.
            await tk.logout().catch(() => undefined);
          }
        : null,
      sendSponsored: signedIn
        ? async ({ chainId, to, data, value, coin }) => {
            const walletAccount = gloamAccount(tk.wallets);
            const organizationId = tk.session?.organizationId;
            const client = tk.httpClient as unknown as SponsorClient | undefined;
            if (!walletAccount || !organizationId || !client) throw new GasNotSent(sponsorRefusedText(coin));
            return sendSponsored(client, { organizationId, chainId, from: walletAccount.address as `0x${string}`, to, data, value, coin });
          }
        : null,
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
