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

/** A face as a short name (m3, f0) that stays the same across app builds, for saving. */
export function faceKey(face: number | null): string | null {
  if (face === null) return null;
  const m = MALE.indexOf(face);
  if (m >= 0) return `m${m}`;
  const f = FEMALE.indexOf(face);
  return f >= 0 ? `f${f}` : null;
}

export function faceFrom(key: string | null | undefined): number | null {
  const hit = /^([mf])(\d+)$/.exec(key ?? '');
  if (!hit) return null;
  return (hit[1] === 'm' ? MALE : FEMALE)[Number(hit[2])] ?? null;
}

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
