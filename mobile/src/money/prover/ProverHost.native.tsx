import { useRef, useState, useSyncExternalStore } from 'react';
import { View } from 'react-native';
import { WebView } from 'react-native-webview';

import { GLOAM_ORIGIN } from '../config';
import { answer, attach, detach, isWanted, subscribeWanted } from './host';
import { PROVER_HTML } from './page';

// The package types its props as WebViewProps & P with P = undefined, which is never; give P a real type.
const Web = WebView<object>;

/**
 * A hidden WebView that makes proofs. Mounted once at the root, it loads only
 * when the first proof is asked for. Its page is the app's own (PROVER_HTML),
 * under gloam.trade's origin so it can fetch the circuit files and use WebCrypto.
 */
export function ProverHost() {
  const wanted = useSyncExternalStore(subscribeWanted, isWanted, isWanted);
  const ref = useRef<WebView<object>>(null);
  // Android's WebView is dead once its renderer goes; a fresh one (new key) loads the page again so queued requests go in.
  const [life, setLife] = useState(0);
  if (!wanted) return null;
  return (
    <View style={{ position: 'absolute', width: 1, height: 1, opacity: 0 }} pointerEvents="none">
      <Web
        key={life}
        ref={ref}
        source={{ html: PROVER_HTML, baseUrl: `${GLOAM_ORIGIN}/` }}
        originWhitelist={['https://*']}
        javaScriptEnabled
        onMessage={(e) => {
          if (answer(e.nativeEvent.data) === 'ready') attach((js) => ref.current?.injectJavaScript(js));
        }}
        onContentProcessDidTerminate={() => {
          detach('The prover stopped. Try again.');
          ref.current?.reload();
        }}
        onRenderProcessGone={() => {
          detach('The prover stopped. Try again.');
          setLife((n) => n + 1);
        }}
        // Never navigates anywhere: the page is ours and stays put.
        onShouldStartLoadWithRequest={(r) => r.url === 'about:blank' || r.url.startsWith(GLOAM_ORIGIN)}
      />
    </View>
  );
}
