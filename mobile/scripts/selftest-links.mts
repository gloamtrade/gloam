/**
 * Links that open the app (src/links/opened.ts and app/+native-intent.tsx):
 * which ones open Send or Claim, which land Home, and which are left alone.
 *
 * Run: npx tsx scripts/selftest-links.mts
 */
const { readIncoming, takeIncoming } = await import('../src/links/opened');
const { redirectSystemPath } = await import('../src/app/+native-intent');

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) passed++;
  else {
    failed++;
    console.log(`FAIL ${name}`, detail ?? '');
  }
}
const reads = (name: string, url: string, kind: 'request' | 'claim' | null) => {
  const got = readIncoming(url);
  check(name, (got?.kind ?? null) === kind, got);
};
const goes = (name: string, url: string, to: string, kept: 'request' | 'claim' | null) => {
  takeIncoming();
  const out = redirectSystemPath({ path: url, initial: true });
  const k = takeIncoming();
  check(name, out === to && (k?.kind ?? null) === kept, { out, k });
};

// What opens a flow
reads('request link', 'https://www.gloam.trade/r#a8Kd93LmQ2', 'request');
reads('request link, apex', 'https://gloam.trade/r#a8Kd93LmQ2', 'request');
reads('request link, # encoded', 'https://www.gloam.trade/r%23a8Kd93LmQ2', 'request');
reads('claim link', 'https://www.gloam.trade/c#gloam1=abcdef', 'claim');
reads('older claim form', 'https://www.gloam.trade/#claim=gloam1=abcdef', 'claim');
reads('scheme request', 'gloam://r#a8Kd93LmQ2', 'request');
reads('scheme request, three slashes', 'gloam:///r#a8Kd93LmQ2', 'request');
reads('scheme claim', 'gloam://c#gloam1=abc', 'claim');

// What never opens one
reads('another site with the same path', 'https://evil.example/r#a8Kd93LmQ2', null);
reads('gloam.trade inside another host', 'https://gloam.trade.evil.example/r#a8Kd93LmQ2', null);
reads('plain http', 'http://www.gloam.trade/r#a8Kd93LmQ2', null);
reads('site page', 'https://www.gloam.trade/docs', null);
reads('request code too short', 'https://www.gloam.trade/r#abc', null);
reads('app screen', 'gloam:///dev-flows', null);
reads('a bare address', '0x4c1D000000000000000000000000000000007e1a', null);

// Where the app goes
goes('request goes Home, kept', 'https://www.gloam.trade/r#a8Kd93LmQ2', '/', 'request');
goes('claim goes Home, kept', 'gloam://c#gloam1=abc', '/', 'claim');
goes('other gloam.trade page goes Home', 'https://www.gloam.trade/docs', '/', null);
goes('app screen left alone', 'gloam:///settings', 'gloam:///settings', null);
goes('other site left alone', 'https://evil.example/r#a8Kd93LmQ2', 'https://evil.example/r#a8Kd93LmQ2', null);
check('taken once', takeIncoming() === null);

console.log(`links: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
