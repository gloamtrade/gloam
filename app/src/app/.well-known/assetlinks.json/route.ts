/**
 * Tells Android which app may open gloam.trade payment request and claim links,
 * and use gloam.trade passkeys.
 *
 * ANDROID_CERT_SHA256 holds the SHA-256 fingerprint of the key that signs the app
 * on Google Play (Play Console, App signing), AA:BB:... form; several may be given,
 * comma-separated. Until it is set this answers 404.
 */
const PACKAGE = "trade.gloam.app";
const FINGERPRINT = /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/;

export function GET() {
  const prints = (process.env.ANDROID_CERT_SHA256 ?? "")
    .split(",")
    .map((s) => s.trim().toUpperCase())
    .filter((s) => FINGERPRINT.test(s));
  if (prints.length === 0) return new Response("Not found", { status: 404 });
  return Response.json(
    [
      {
        relation: ["delegate_permission/common.handle_all_urls", "delegate_permission/common.get_login_creds"],
        target: { namespace: "android_app", package_name: PACKAGE, sha256_cert_fingerprints: prints },
      },
    ],
    { headers: { "Cache-Control": "public, max-age=3600" } },
  );
}
