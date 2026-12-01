# Gloam mobile

The Gloam app for iOS and Android. Private by default: one private balance, and the basics only.

- Send privately to an @name, an address, or as a claim link
- Receive with a QR code, your @name or a payment link
- Add money from a wallet, another chain or an exchange
- Cash out to a public wallet
- Receipts for every payment, and Prove: a link that shows one payment and nothing else
- History by day, Settings (Face ID, hide amounts, backup, alerts without amounts)

Payroll, swaps and partner tools stay on [gloam.trade](https://gloam.trade).

Balances and payments are sample data for now. Sign-in is real (Turnkey) in a development or store build.

## See it

```bash
npm install
```

**In the browser** (fastest, sample sign-in):

```bash
npx expo start --web
```

**On your phone with Expo Go** (sample sign-in, no Live Activities): install Expo Go, then

```bash
npx expo start
```

and scan the QR code with the Camera app (iPhone) or Expo Go (Android). Phone and Mac on the same Wi-Fi.

**A real build on your iPhone** (real sign-in, Liquid Glass, Live Activities): plug the iPhone in, trust the Mac, turn on Developer Mode (Settings > Privacy & Security), then

```bash
npx expo run:ios --device
```

Xcode signs it with your Apple Developer team (Xcode > Settings > Accounts). It has to be the paid team: the app asks for Sign in with Apple and the gloam.trade passkey domain, which a free Apple ID can't sign.

With the Turnkey ids in `.env.local`, sign-in is real and the app says so on home ("Preview: sign-in is real, balances are samples"). Deposit and receive addresses, the sample recovery phrase and "I already have a wallet" are hidden in that build, so nobody can send real money to a sample address.

**iOS Simulator**: Xcode needs its iOS platform once (a large download), then

```bash
xcodebuild -downloadPlatform iOS
npx expo run:ios
```

**Android phone**: turn on USB debugging, plug it in, then `npx expo run:android`.

## Sign-in (Turnkey)

Same Turnkey organization as gloam.trade, so the same email opens the same Gloam wallet on both. Copy `.env.example` to `.env.local` and fill in the two public ids (the web's `NEXT_PUBLIC_TURNKEY_*`).

Still to switch on, outside the code:

- **Google**: an OAuth web client in Google Cloud, its id in `EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID`, and that client id added in the Turnkey dashboard. Until then the Google button says it is coming soon.
- **Apple**: Sign in with Apple on the App ID `trade.gloam.app` (app.json already asks for it), and the bundle id allowed for Apple in the Turnkey dashboard.
- **Passkeys**: they belong to `gloam.trade`, like on the web. Apple and Android read `/.well-known/apple-app-site-association` and `/.well-known/assetlinks.json` from `https://gloam.trade` without following redirects, and the bare domain redirects to www today. It needs to serve those two files itself, with the Apple Team ID and the Android signing key.

Built with Expo (SDK 58) and React Native. Type is Aeonik.
