/**
 * Blindfolded portraits, one style: everyone's face, nobody's eyes on your
 * money. People pick one at sign-up; contacts use them too.
 */
export const MALE: number[] = [
  require('../../assets/avatars/pool/m0.png'),
  require('../../assets/avatars/pool/m1.png'),
  require('../../assets/avatars/pool/m2.png'),
  require('../../assets/avatars/pool/m3.png'),
  require('../../assets/avatars/pool/m4.png'),
  require('../../assets/avatars/pool/m5.png'),
  require('../../assets/avatars/pool/m6.png'),
];

export const FEMALE: number[] = [
  require('../../assets/avatars/pool/f0.png'),
  require('../../assets/avatars/pool/f1.png'),
  require('../../assets/avatars/pool/f2.png'),
  require('../../assets/avatars/pool/f3.png'),
  require('../../assets/avatars/pool/f4.png'),
  require('../../assets/avatars/pool/f5.png'),
  require('../../assets/avatars/pool/f6.png'),
  require('../../assets/avatars/pool/f7.png'),
  require('../../assets/avatars/pool/f8.png'),
];

/** The sample contacts' faces. */
export const avatars: Record<string, number> = {
  duke: MALE[0],
  robin: MALE[1],
  kris: MALE[2],
  romeo: MALE[3],
  yomi: FEMALE[0],
};

/** A fresh random order, so every sign-up sees a different lineup. */
export function shuffled<T>(list: T[]): T[] {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
