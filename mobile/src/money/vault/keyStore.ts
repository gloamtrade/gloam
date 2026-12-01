/**
 * Where the notes key lives. On the web preview there is no secure storage, so
 * the key is kept in memory only: notes there never outlive the page (and the
 * preview never holds real money).
 */
export type KeyStore = { get: () => Promise<Uint8Array | null>; set: (key: Uint8Array) => Promise<void>; clear: () => Promise<void> };

let held: Uint8Array | null = null;

export const keyStore: KeyStore = {
  get: async () => held,
  set: async (k) => {
    held = k;
  },
  clear: async () => {
    held = null;
  },
};
