// Preview version of html.js (only used by the web preview).
import React, { useEffect, useRef, useState } from 'react';
import { docOf } from './htmldoc';

export function HtmlBody({ html, hideQuote, images }) {
  const ref = useRef(null);
  const [h, setH] = useState(90);
  const [ready, setReady] = useState(0);
  const fit = () => { const d = ref.current && ref.current.contentDocument; const m = d && d.getElementById('m'); if (!m) return; m.style.zoom = 1; const w = m.scrollWidth, v = ref.current.clientWidth; if (w > v + 2) m.style.zoom = v / w; setH(Math.ceil(m.getBoundingClientRect().height) + 4); };
  useEffect(() => { const d = ref.current && ref.current.contentDocument; if (d && images) [...d.images].forEach((i) => { if (images[i.src]) i.src = images[i.src]; }); fit(); }, [images, ready]);
  return React.createElement('iframe', { ref, title: 'message', sandbox: 'allow-same-origin allow-popups', srcDoc: docOf(html, hideQuote), onLoad: () => { setReady((n) => n + 1); setTimeout(fit, 300); }, style: { border: 0, width: '100%', height: h } });
}
