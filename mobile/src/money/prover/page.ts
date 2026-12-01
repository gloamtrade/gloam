import { SNARKJS_SOURCE } from './snarkjs.generated';

/**
 * The proving page: snarkjs plus a small runner, the same groth16 fullProve
 * gloam.trade runs in the browser. On a phone it lives in a hidden WebView
 * (WKWebView / Android WebView have WebAssembly; Hermes does not); on the web
 * preview it runs in the page itself.
 *
 * The runner fetches a circuit's files once, checks each against its SHA-256
 * fingerprint, keeps them in memory, and proves. Inputs and the proof never
 * leave the device; only the public circuit files are downloaded.
 */
export const RUNNER = `
(function () {
  if (window.gloamProve) return;
  var files = new Map();
  function hex(buf) {
    return Array.from(new Uint8Array(buf), function (b) { return b.toString(16).padStart(2, '0'); }).join('');
  }
  function load(f) {
    if (files.has(f.url)) return files.get(f.url);
    var p = fetch(f.url, { cache: 'force-cache' }).then(function (res) {
      if (!res.ok) throw new Error('Could not load ' + f.url + ' (' + res.status + ')');
      return res.arrayBuffer();
    }).then(function (buf) {
      return crypto.subtle.digest('SHA-256', buf).then(function (d) {
        if (hex(d) !== f.sha256) throw new Error('Fingerprint mismatch for ' + f.url);
        return new Uint8Array(buf);
      });
    });
    files.set(f.url, p);
    p.catch(function () { files.delete(f.url); });
    return p;
  }
  window.gloamProve = function (req) {
    var t0 = performance.now();
    return Promise.all([load(req.wasm), load(req.zkey)]).then(function (got) {
      var t1 = performance.now();
      return snarkjs.groth16.fullProve(req.input, { type: 'mem', data: got[0] }, { type: 'mem', data: got[1] }).then(function (out) {
        return { proof: out.proof, publicSignals: out.publicSignals, loadMs: Math.round(t1 - t0), proveMs: Math.round(performance.now() - t1) };
      });
    });
  };
})();
`;

/** The page a WebView loads: snarkjs, the runner, and the bridge back to the app. */
export const PROVER_HTML = `<!doctype html><html><head><meta charset="utf-8"></head><body>
<script>${SNARKJS_SOURCE.replace(/<\/script/gi, '<\\/script')}</script>
<script>${RUNNER}
window.gloamRun = function (id, req) {
  window.gloamProve(req).then(function (result) {
    window.ReactNativeWebView.postMessage(JSON.stringify({ id: id, ok: true, result: result }));
  }, function (e) {
    window.ReactNativeWebView.postMessage(JSON.stringify({ id: id, ok: false, error: String((e && e.message) || e) }));
  });
};
window.ReactNativeWebView.postMessage(JSON.stringify({ ready: true }));
</script></body></html>`;
