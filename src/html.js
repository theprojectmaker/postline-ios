// A formatted message on the phone: as tall as its content, so the conversation scrolls as one page. Links open in the browser.
import React, { useEffect, useRef, useState } from 'react';
import { Linking, View } from 'react-native';
import { WebView } from 'react-native-webview';
import { docOf } from './htmldoc';

const WATCH = `(function(){var m=document.getElementById('m'),last=0;
function fit(){m.style.zoom=1;var w=Math.max(m.scrollWidth,document.body.scrollWidth),v=window.innerWidth;if(w>v+2)m.style.zoom=v/w;var h=Math.ceil(m.getBoundingClientRect().height);if(Math.abs(h-last)>1){last=h;window.ReactNativeWebView.postMessage(String(h));}}
function bad(i){i.style.visibility='hidden';}
document.addEventListener('error',function(e){if(e.target&&e.target.tagName==='IMG')bad(e.target);},true);
document.addEventListener('load',function(e){if(e.target&&e.target.tagName==='IMG'){e.target.style.visibility='';fit();}},true);
[].forEach.call(document.images,function(i){if(i.complete&&!i.naturalWidth)bad(i);});
window.addEventListener('resize',fit);window.plPics=function(p){[].forEach.call(document.images,function(i){var d=p[i.src];if(d)i.src=d;});};fit();setTimeout(fit,300);setTimeout(fit,1200);})();true;`;

export function HtmlBody({ html, hideQuote, images }) {
  const ref = useRef(null);
  const [h, setH] = useState(90);
  const [ready, setReady] = useState(false);
  const src = React.useMemo(() => ({ html: docOf(html, hideQuote), baseUrl: 'about:blank' }), [html, hideQuote]);
  useEffect(() => { if (ready && images && ref.current) ref.current.injectJavaScript(`window.plPics&&window.plPics(${JSON.stringify(images).replace(/</g, '\\u003c')});true;`); }, [ready, images, src]);
  return (
    <View style={{ height: h }}>
      <WebView ref={ref} source={src} originWhitelist={['*']} scrollEnabled={false} injectedJavaScript={WATCH} onLoadStart={() => setReady(false)} onLoadEnd={() => setReady(true)}
        onMessage={(e) => { const n = Number(e.nativeEvent.data); if (n > 0 && n < 60000) setH(n + 4); }}
        onContentProcessDidTerminate={() => ref.current && ref.current.reload()}
        onShouldStartLoadWithRequest={(r) => { if (/^about:/.test(r.url)) return true; if (/^(https?:|mailto:|tel:)/i.test(r.url)) Linking.openURL(r.url).catch(() => {}); return false; }}
        allowsLinkPreview dataDetectorTypes="none" style={{ flex: 1, backgroundColor: 'transparent' }} />
    </View>
  );
}
