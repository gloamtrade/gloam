import type { Context, ReactNode } from 'react';

import type { AuthApi } from './types';

/** The web preview never loads the wallet kit (it is native only); the sample flow is used instead. */
export function TurnkeyAuth({ children }: { ctx: Context<AuthApi>; children: ReactNode }) {
  return <>{children}</>;
}
