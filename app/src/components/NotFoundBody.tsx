"use client";

/**
 * The 404 page's body, fetched only when a 404 is shown.
 *
 * The 404 page rides along in every page's payload (the root layout's
 * not-found boundary), and the browser fetches every component that payload
 * names, shown or not. When the page named Header, FlowField and Link itself,
 * Next resolved them to the home page's scripts (the first page that uses
 * them), so every other page downloaded the home page's code as well. Now the
 * payload names only this wrapper; the view (NotFoundView) loads when a 404 is
 * actually shown, and a 404 opened directly is still rendered whole on the
 * server. React's own lazy rather than next/dynamic, so the home page, which
 * uses no next/dynamic, does not take on its runtime for this.
 */
import { lazy, Suspense } from "react";

const NotFoundView = lazy(() => import("./NotFoundView").then((m) => ({ default: m.NotFoundView })));

export function NotFoundBody() {
  return (
    <Suspense fallback={null}>
      <NotFoundView />
    </Suspense>
  );
}
