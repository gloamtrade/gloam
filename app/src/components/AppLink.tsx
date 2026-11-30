/**
 * A link from the marketing pages into /app: a full page load, never a
 * client-side one. /app is served with its own enforced policy (next.config
 * CSP_APP_ENFORCED) and a policy belongs to the document, so a client-side
 * link from the site kept the site's weaker one for the whole visit (30
 * November sweep). A full load also means the site never downloads the app's
 * wallet and proof code until someone opens it.
 */
import type { AnchorHTMLAttributes } from "react";

type Props = AnchorHTMLAttributes<HTMLAnchorElement> & { href: string };

export function AppLink({ href, ...rest }: Props) {
  return <a href={href} {...rest} />;
}
