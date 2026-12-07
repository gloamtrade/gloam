/**
 * Tells iPhones which gloam.trade links open the Gloam app (payment requests and
 * claim links), and that the app may use gloam.trade passkeys. Apple reads it from
 * https://gloam.trade and https://www.gloam.trade, as JSON, and follows no redirect.
 *
 * APPLE_TEAM_ID is the Apple Developer team that signs trade.gloam.app. Until it is
 * set this answers 404, so no phone ties these links to a team.
 */
const BUNDLE_ID = "trade.gloam.app";

export function GET() {
  const team = process.env.APPLE_TEAM_ID?.trim() ?? "";
  if (!/^[A-Z0-9]{10}$/.test(team)) return new Response("Not found", { status: 404 });
  const app = `${team}.${BUNDLE_ID}`;
  return Response.json(
    {
      applinks: {
        details: [
          {
            appIDs: [app],
            components: [
              { "/": "/r", "#": "?*", comment: "A payment request" },
              { "/": "/c", "#": "?*", comment: "A claim link" },
              { "/": "/", "#": "claim=*", comment: "A claim link in the older form" },
            ],
          },
        ],
      },
      webcredentials: { apps: [app] },
    },
    { headers: { "Cache-Control": "public, max-age=3600" } },
  );
}
