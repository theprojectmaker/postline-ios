// The page a formatted message is shown in. No script from a message can run: the server removes scripts and the page forbids them.
export const hasQuote = (m) => /class="[^"]*(gmail_quote|adL)/.test(m.html || '') && !/Forwarded message/.test(m.text || '');
export const docOf = (html, hideQuote) => `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src https: data:; style-src 'unsafe-inline'">
<style>html,body{margin:0;padding:0;background:#fff}body{font:15px/1.5 -apple-system,Roboto,Arial,sans-serif;color:#1f1f1f;overflow-wrap:anywhere;-webkit-text-size-adjust:100%;overflow:hidden}
#m{display:flow-root}table,div{max-width:100%!important}table{box-sizing:border-box}img{max-width:100%;height:auto}a{color:#0b57d0}blockquote{margin:0 0 0 8px;padding-left:10px;border-left:2px solid #dadce0}p:first-child{margin-top:0}pre{white-space:pre-wrap}
${hideQuote ? '.gmail_quote,.gmail_quote_container,.adL{display:none!important}' : ''}</style></head><body><div id="m">${html}</div></body></html>`;
