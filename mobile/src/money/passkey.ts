/**
 * The web preview has no passkey backup: it never holds real money. The phone's
 * version is passkey.native.ts.
 */
export type PasskeyFailure = 'cancelled' | 'unsupported' | 'nokey' | 'failed';

export class PasskeyBackupError extends Error {
  constructor(
    message: string,
    readonly kind: PasskeyFailure,
  ) {
    super(message);
    this.name = 'PasskeyBackupError';
  }
}

export function passkeyBackupPossible(): boolean {
  return false;
}

export async function passkeySecret(_mode: 'create' | 'use'): Promise<Uint8Array> {
  throw new PasskeyBackupError('Passkey backups work in the Gloam app.', 'unsupported');
}

export const passkeyKeys = {
  get: async (_address: string): Promise<Uint8Array | null> => null,
  set: async (_address: string, _secret: Uint8Array): Promise<void> => {},
  clear: async (_address: string): Promise<void> => {},
};
