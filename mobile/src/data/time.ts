const DAY = 24 * 60 * 60 * 1000;

function startOfDay(ms: number) {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** How many calendar days ago (0 = today). */
function daysAgo(at: number, now = Date.now()) {
  return Math.round((startOfDay(now) - startOfDay(at)) / DAY);
}

/** Clock time: 2:14 PM. */
export function time(at: number) {
  return new Date(at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
}

/** Short label for a row: Now, 2:14 PM, Yesterday, Mon, Nov 28. */
export function whenLabel(at: number, now = Date.now()) {
  if (now - at < 60_000) return 'Now';
  const d = daysAgo(at, now);
  if (d === 0) return time(at);
  if (d === 1) return 'Yesterday';
  if (d < 7) return new Date(at).toLocaleDateString('en-US', { weekday: 'short' });
  return new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

/** Section header in history: Today, Yesterday, Mon 30 Nov. */
export function dayLabel(at: number, now = Date.now()) {
  const d = daysAgo(at, now);
  if (d === 0) return 'Today';
  if (d === 1) return 'Yesterday';
  const date = new Date(at);
  return `${date.toLocaleDateString('en-US', { weekday: 'short' })} ${date.getDate()} ${date.toLocaleDateString('en-US', { month: 'short' })}`;
}

/** Full date on a receipt: Mon 30 Nov 2026, 2:14 PM. */
export function fullDate(at: number) {
  const date = new Date(at);
  return `${date.toLocaleDateString('en-US', { weekday: 'short' })} ${date.getDate()} ${date.toLocaleDateString('en-US', { month: 'short' })} ${date.getFullYear()}, ${time(at)}`;
}

/** A short receipt number that reads well aloud: GL-7F3K-29QA. */
export function receiptNo(id: string) {
  const abc = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  let h = 2166136261;
  for (const ch of `gloam:${id}`) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
  let out = '';
  for (let i = 0; i < 8; i++) {
    out += abc[h % abc.length];
    h = Math.imul(h ^ (h >>> 13), 2246822519) >>> 0;
  }
  return `GL-${out.slice(0, 4)}-${out.slice(4)}`;
}
