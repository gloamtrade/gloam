#!/usr/bin/env bash
# Ships the app's code to every installed test build over the air (EAS Update),
# no new APK or TestFlight build needed. Only for JS and asset changes: a new
# native module, permission or SDK bump needs a new build and a runtimeVersion bump
# in app.json.
#
#   npm run update -- "What changed"                          (testers, channel preview)
#   CHANNEL=production npm run update -- "What changed"      (App Store and Play builds)
#
# The build-time ids (Turnkey, Google) come from .env.local, the same as a local
# build. Without them an update would fall back to the sample sign-in, so this
# refuses to publish when they're missing.
set -euo pipefail
cd "$(dirname "$0")/.."
msg="${1:-Update}"
channel="${CHANNEL:-preview}"
environment=preview
# Store builds run real money with sending on (eas.json, production profile). An update
# to their channel must carry the same switches, or it would turn the store app into
# the sample on its next open.
if [ "$channel" = production ]; then
  export EXPO_PUBLIC_MONEY_LIVE=1 EXPO_PUBLIC_MONEY_SEND_LIVE=1
  environment=production
fi
[ -f .env.local ] || { echo "No .env.local: an update without the sign-in ids would ship the sample flow." >&2; exit 1; }
set -a; . ./.env.local; set +a
[ -n "${EXPO_PUBLIC_TURNKEY_ORGANIZATION_ID:-}" ] || { echo "EXPO_PUBLIC_TURNKEY_ORGANIZATION_ID is empty in .env.local." >&2; exit 1; }
rm -rf dist
npx -y eas-cli@latest update --channel "$channel" --environment "$environment" --message "$msg" --non-interactive
