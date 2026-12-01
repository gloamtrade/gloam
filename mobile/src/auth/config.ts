import Constants, { ExecutionEnvironment } from 'expo-constants';
import { Platform } from 'react-native';

/**
 * Gloam wallets on the phone: the same Turnkey organization as gloam.trade, so
 * the same email (or Google, or passkey) opens the same wallet on both.
 * Public ids only; nothing secret lives in the app.
 */
export const TURNKEY = {
  organizationId: process.env.EXPO_PUBLIC_TURNKEY_ORGANIZATION_ID?.trim() ?? '',
  authProxyConfigId: process.env.EXPO_PUBLIC_TURNKEY_AUTH_PROXY_CONFIG_ID?.trim() ?? '',
  /** Google OAuth web client id (Google Cloud), used on iOS and Android. */
  googleWebClientId: process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID?.trim() ?? '',
  /** Apple Services ID, for Sign in with Apple on Android. iOS uses the bundle id. */
  appleServicesId: process.env.EXPO_PUBLIC_APPLE_SERVICES_ID?.trim() ?? '',
  /** Passkeys belong to gloam.trade, the same as on the web. Never change it once people have passkeys. */
  rpId: process.env.EXPO_PUBLIC_PASSKEY_RP_ID?.trim() || 'gloam.trade',
  appScheme: 'gloam',
  iosBundleId: 'trade.gloam.app',
};

/** Expo Go has none of the native modules the wallet kit needs. */
const inExpoGo = Constants.executionEnvironment === ExecutionEnvironment.StoreClient;

/**
 * Real sign-in runs in a development or store build with both ids set.
 * Everywhere else (web preview, Expo Go, no ids) the sample flow stands in.
 */
export const TURNKEY_LIVE = Platform.OS !== 'web' && !inExpoGo && TURNKEY.organizationId !== '' && TURNKEY.authProxyConfigId !== '';

/** Which ways to sign in are set up. Email works with the ids alone. */
export const METHODS = {
  google: TURNKEY.googleWebClientId !== '',
  apple: Platform.OS === 'ios' || TURNKEY.appleServicesId !== '',
};
