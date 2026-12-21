// Backend B (default): drives the Gmail WEBSITE in a signed-in Chrome profile, the same way the Classroom checker drives Google
// Classroom. Needs no Google API approval. Sign in once with bridge/login-gmail.cmd; the session lives in bridge/profile (gitignored).
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { here } from './config.mjs';

const BASE = 'https://mail.google.com/mail/u/0/';
const COMPOSE_BTN = 'div[gh="cb"] div[role="button"], div.T-I.T-I-KE.L3';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function loadPlaywright() {
  try { return await import('playwright-core'); } catch { /* fall back to the Classroom checker's copy */ }
  const p = path.resolve(here, '..', '..', 'classroom-checker', 'node_modules', 'playwright-core', 'index.mjs');
  return import(pathToFileURL(p).href);
}
const isLogin = (u) => /accounts\.google\.com|\/signin|ServiceLogin/i.test(u);

export async function makeWebBackend(cfg, log = console.log) {
  const { chromium } = await loadPlaywright();
  const ctx = await chromium.launchPersistentContext(cfg.profile, {
    channel: 'chrome', headless: cfg.headless !== false, viewport: { width: 1400, height: 1000 }, args: ['--disable-background-mode'],
    ...(cfg.chromePath ? { executablePath: cfg.chromePath, channel: undefined } : cfg.chromium ? { channel: undefined } : {}), // chromium: Playwright's own build (Linux ARM has no Google Chrome)
  });
  // a frozen Gmail tab never answers (page scripts have no time limit of their own), so every job gets one
  const limit = (p, ms, what) => { let t; return Promise.race([p, new Promise((_, no) => { t = setTimeout(() => no(Object.assign(new Error(`Gmail did not confirm in time (${what})`), { frozen: true })), ms); })]).finally(() => clearTimeout(t)); };
  const shut = (p) => limit(p.close(), 5000, 'close').catch(() => {});
  let page = ctx.pages()[0] || await ctx.newPage();
  page.setDefaultTimeout(20000);
  let queue = Promise.resolve();
  async function fresh() { await shut(page); page = await limit(ctx.newPage(), 20000, 'new tab'); page.setDefaultTimeout(20000); }
  const crashed = (e) => /crash|closed|Target page|Navigation failed/i.test(String(e && e.message));
  // one thing at a time on the one page; a crashed tab is replaced and the step retried once
  let born = Date.now();
  const run = (fn) => { const step = async () => { if (Date.now() - born > 60 * 60000) { born = Date.now(); await fresh(); } try { return await limit(fn(), 120000, 'main tab'); } catch (e) { if (e.frozen) { log('main tab froze at ' + where + ', opening a fresh one'); await fresh(); throw e; } if (!crashed(e)) throw e; log('page crashed, opening a fresh tab'); await fresh(); return limit(fn(), 120000, 'main tab'); } }; const p = queue.then(step, step); queue = p.catch(() => {}); return p; };
  const shot = async (n) => { try { await page.screenshot({ path: path.join(here, `last-${n}.png`) }); } catch { /* ignore */ } };

  let where = 'idle', lastProgress = Date.now();
  const at = (x) => { lastProgress = Date.now(); where = x + ' @ ' + new Date().toISOString().slice(11, 19); };
  async function go(hash, p = page, waitFor = 'tr.zA, div.nH.h7, .a3s, div[role="main"]') {
    at('goto ' + hash.slice(0, 30));
    const page_ = p;
    await page_.goto(BASE + hash, { waitUntil: 'domcontentloaded' });
    if (isLogin(page_.url())) throw Object.assign(new Error('Not signed in to Gmail — run bridge\\login-gmail.cmd, sign in, close the window'), { fatal: true });
    await page_.waitForSelector(waitFor.split(', ').map((x) => x + ':visible').join(', '), { timeout: 15000 }).catch(() => {});
    if (isLogin(page_.url())) throw Object.assign(new Error('Not signed in to Gmail — run bridge\\login-gmail.cmd'), { fatal: true });
    await sleep(600);
  }

  // the list DOM is reused between views: wait until the tab title says which view is showing, then let the rows settle
  const HASH = { inbox: '#search/in%3Ainbox', sent: '#sent', starred: '#starred' };
  const TITLES = { inbox: /^(Search results|Inbox)/i, sent: /^Sent/i, starred: /^Starred/i };
  async function waitView(slug, p = page) {
    if (slug !== 'inbox') for (let i = 0; i < 16; i++) { if (TITLES[slug] ? TITLES[slug].test(await p.title()) : i > 6) break; await sleep(250); }
    // the list DOM fills in gradually (slowly while other tabs are busy): wait until the number of visible rows stops changing
    let prev = -1;
    for (let i = 0; i < 24; i++) {
      await sleep(400);
      const n = await p.evaluate(() => [...document.querySelectorAll('tr.zA')].filter((t) => t.offsetParent !== null).length).catch(() => 0);
      if (n > 0 && n === prev && i >= 2) break;
      prev = n;
    }
    await sleep(300);
  }

  // ---- list rows -> summaries (also the change signature)
  const rows = new Map(); // id -> summary from the latest list view
  // Reading a conversation here marks it read in Gmail. It goes in this list first and only leaves it once Gmail shows it unread again
  // (or the user marked it read), so the app never sees the moment in between.
  const keepUnread = new Map(); // id -> since
  const holding = (id) => { const t = keepUnread.get(id); if (t && Date.now() - t > 5 * 60000) { keepUnread.delete(id); log('keep unread: gave up on', id.slice(-6)); return false; } return !!t; };
  async function restoreUnread(id, p) { // in the same tab that opened it: that one knows at once that the mail is read now
    for (let n = 0; n < 4 && keepUnread.has(id); n++) {
      try {
        if ((await p.evaluate(() => location.hash)) !== HASH.inbox) { await go(HASH.inbox, p); await waitView('inbox', p); }
        const row = p.locator(`tr.zA:visible:has([data-legacy-thread-id="${id}"])`).first();
        if (!(await row.count())) { keepUnread.delete(id); return; } // archived or deleted meanwhile
        const isUnread = () => row.evaluate((e) => e.classList.contains('zE'));
        if (await isUnread()) { await sleep(1200); if (await isUnread() && n > 0) { keepUnread.delete(id); return; } if (await isUnread()) continue; } // the list can be a moment behind
        await row.locator('div[role="checkbox"]').first().click({ timeout: 5000 });
        await sleep(300);
        await p.locator('div[role="button"][aria-label="Mark as unread"]:visible').first().click({ timeout: 4000 }).catch(() => {});
        for (let i = 0; i < 12 && !(await isUnread()); i++) await sleep(250);
        const ok = await isUnread();
        if ((await row.locator('div[role="checkbox"]').first().getAttribute('aria-checked').catch(() => '')) === 'true') await row.locator('div[role="checkbox"]').first().click({ timeout: 3000 }).catch(() => {});
        if (ok) { keepUnread.delete(id); log('kept unread', id.slice(-6), 'try ' + (n + 1)); return; }
      } catch (e) { if (e.frozen || crashed(e)) throw e; log('keep unread', id.slice(-6), String(e.message).split('\n')[0].slice(0, 80)); }
      await sleep(1000);
    }
  }
  async function readRowsOn(p, max) {
    const raw = await p.evaluate(() => [...document.querySelectorAll('tr.zA')].filter((tr) => tr.offsetParent !== null).map((tr) => {
      const idEl = tr.querySelector('[data-legacy-thread-id]');
      const nameEl = tr.querySelector('.yW span[email], .yP, .zF');
      const dateEl = tr.querySelector('td.xW span[title], td.xW span');
      const subj = tr.querySelector('.bog');
      return {
        id: idEl ? idEl.getAttribute('data-legacy-thread-id') : '',
        subject: subj ? subj.innerText : '',
        fromName: nameEl ? (nameEl.getAttribute('name') || nameEl.innerText) : '',
        fromEmail: nameEl ? (nameEl.getAttribute('email') || '') : '',
        snippet: (tr.querySelector('.y2') || {}).innerText || '',
        date: dateEl ? (dateEl.getAttribute('title') || dateEl.innerText) : '',
        unread: tr.classList.contains('zE'),
        star: !!tr.querySelector('.T-KT-Jp, [aria-label="Starred"]'),
        att: !!tr.querySelector('.brd, [aria-label*="ttachment"]'),
        count: ((tr.querySelector('.yW .bx0, .yX .bx0') || {}).innerText || '').replace(/[^\d]/g, ''),
        who: [...new Set([...tr.querySelectorAll('.yW span[email]')].map((x) => x.innerText.trim()).filter(Boolean))].join(', '),
      };
    }));
    for (const r of raw) if (r.id && !r.unread && holding(r.id)) r.unread = true; // opened by this server a moment ago, about to be unread again
    return raw.filter((r) => r.id).slice(0, max);
  }
  const readRows = (max) => { at('readRows'); return readRowsOn(page, max); };
  const rowToSummary = (r, flag) => {
    const date = Date.parse(r.date.replace(/ | /g, ' ')) || Date.now();
    const sig = [r.snippet, r.unread, r.star, r.date, r.count].join('|');
    return { id: r.id, h: sig, c: [r.snippet, r.date, r.count].join('|'), who: r.who || '', subject: (r.subject || '(no subject)').trim(), from: r.fromEmail ? `${r.fromName} <${r.fromEmail}>` : r.fromName, snippet: r.snippet.replace(/^\s*-\s*/, '').trim(), date,
      unread: r.unread, n: Number(r.count) || 1, flags: [flag, ...(r.star ? ['star'] : [])], att: r.att };
  };
  const BOXES = [['inbox', 'inbox', 'inbox'], ['sent', 'sent', 'sent'], ['starred', 'starred', 'star']];
  let unreadCount = 0, lastInbox = 0;

  // Opens a conversation by clicking its row in whichever list shows it (a direct URL does not open multi-message threads).
  const DBG = !!process.env.PL_DEBUG; let L0 = Date.now(); const lap = (l) => { if (DBG) console.log('    +' + String(Date.now() - L0).padStart(6) + 'ms', l); };
  async function openThread(id, p = page, forUser = false) {
    at('openThread'); L0 = Date.now();
    for (const slug of ['inbox', 'sent', 'starred']) {
      if ((await p.evaluate(() => location.hash).catch(() => '')) !== HASH[slug]) { await go(HASH[slug], p); await waitView(slug, p); }
      const row = p.locator(`tr.zA:visible:has([data-legacy-thread-id="${id}"])`).first();
      lap('list ' + slug + ' ready');
      if (await row.count()) {
        lap('row found');
        await row.scrollIntoViewIfNeeded({ timeout: 2500 }).catch(() => {});
        lap('scrolled');
        if (!forUser && await row.evaluate((e) => e.classList.contains('zE')).catch(() => false)) keepUnread.set(id, Date.now());
        await row.click({ position: { x: 300, y: 12 }, timeout: 8000 });
        lap('clicked');
        return true;
      }
    }
    await go('#all/' + encodeURIComponent(id), p);
    return (await p.locator('h2.hP:visible').count().catch(() => 0)) > 0;
  }

  // ---- one conversation
  async function readThread(id, p = page) {
    at('readThread');
    const sigOf = () => p.evaluate(() => { const v = (e) => e.offsetParent !== null; const h = [...document.querySelectorAll('h2.hP')].find(v); const b = [...document.querySelectorAll('.a3s')].find(v); return (h ? h.innerText : '') + '|' + (b ? b.innerText.slice(0, 60) : '') + '|' + document.querySelectorAll('div.adn').length; });
    const before = await sigOf().catch(() => '');
    if (!(await openThread(id, p))) throw new Error('Thread not found');
    for (let i = 0; i < 24; i++) { const now = await sigOf().catch(() => ''); if (now !== before && /|/.test(now) && now.split('|')[0]) break; await sleep(250); } // wait for THIS thread to replace the previous one
    lap('thread view replaced previous');
    await sleep(400);
    // open every collapsed message
    for (let i = 0; i < 3; i++) {
      const btn = p.locator('[aria-label="Expand all"]:visible, span.aJ6:visible, div.kQ:visible, div.kv:visible').first();
      if (await btn.count() === 0) break;
      await btn.click({ timeout: 1500 }).catch(() => {}); await sleep(250);
    }
    for (let i = 0; i < 40; i++) { // an attachment chip says "Scanning for viruses..." until Gmail has finished with it: wait for that (up to ~12 s)
      const busy = await p.evaluate(() => [...document.querySelectorAll('div.adn')].some((e) => e.offsetParent !== null && /Scanning for viruses/i.test(e.innerText || ''))).catch(() => false);
      if (!busy) break;
      await sleep(300);
    }
    lap('expanded');
    const me = await accountEmail();
    lap('account');
    const data = await p.evaluate(() => {
      const v = (e) => e.offsetParent !== null;
      const subject = ([...document.querySelectorAll('h2.hP')].find(v) || {}).innerText || '';
      const msgs = [...document.querySelectorAll('div.adn[data-message-id]')].filter((e) => v(e) && e.querySelector('.a3s')).map((e) => {
        const body = e.querySelector('.a3s.aiL, .a3s');
        const from = e.querySelector('.gD');
        const seen = new Set();
        const to = [...e.querySelectorAll('.g2[email], .hb span[email]')].map((x) => { const em = x.getAttribute('email'); if (!em || seen.has(em.toLowerCase())) return ''; seen.add(em.toLowerCase()); const n = (x.getAttribute('name') || '').replace(/[<>,;"]/g, ' ').trim(); return n && n !== 'me' && !n.includes('@') ? n + ' <' + em + '>' : em; }).filter(Boolean);
        const dt = e.querySelector('.g3');
        return { id: (e.closest('[data-legacy-message-id]') || e).getAttribute('data-legacy-message-id') || (e.getAttribute('data-message-id') || ''), name: from ? (from.getAttribute('name') || from.innerText) : '', email: from ? from.getAttribute('email') : '',
          to, date: dt ? (dt.getAttribute('title') || dt.innerText) : '', ...(() => {
            if (!body) return { text: '', html: '', imgs: [] };
            const chips = [...body.querySelectorAll('.aQH, .aZo, .aSH, .a6S')];
            chips.forEach((n) => { n.dataset.plDisp = n.style.display; n.style.display = 'none'; }); // keep the attachment chips out of the message text
            const strip = (t) => t.split('\n').filter((l) => !/^[>\s]*(Scanning for viruses\.\.\.|Scanned by Gmail|Add to Drive|Download)\s*$/i.test(l)).join('\n').replace(/\n{3,}/g, '\n\n').trim();
            const text = strip(body.innerText || '');
            chips.forEach((n) => { n.style.display = n.dataset.plDisp || ''; });
            const c = body.cloneNode(true); c.querySelectorAll('.aQH, .aZo, .aSH, .a6S, .ajR, .ajU, .yj6qo, script, iframe, object, embed, form, input, button, link, meta, base, svg').forEach((n) => n.remove());
            const KEEP = new Set(['style', 'class', 'href', 'src', 'width', 'height', 'align', 'valign', 'bgcolor', 'color', 'size', 'face', 'border', 'cellpadding', 'cellspacing', 'colspan', 'rowspan', 'dir', 'alt', 'type', 'start']);
            const imgs = [];
            for (const n of c.querySelectorAll('*')) {
              for (const a of [...n.attributes]) if (!KEEP.has(a.name.toLowerCase())) n.removeAttribute(a.name);
              if (n.hasAttribute('class')) { const k = [...n.classList].filter((x) => /^(gmail_|adL$)/.test(x)); if (k.length) n.setAttribute('class', k.join(' ')); else n.removeAttribute('class'); }
              if (n.tagName === 'A' && !/^(https?:|mailto:|tel:)/i.test(n.getAttribute('href') || '')) n.removeAttribute('href');
              if (n.tagName === 'IMG') {
                const u = n.src || '', w = Number(n.getAttribute('width')) || 0;
                if (!/^https:/.test(u) || (w && w <= 2)) n.remove(); else imgs.push(u);
              }
            }
            const own = c.cloneNode(true); if (!/Forwarded message/.test(text)) own.querySelectorAll('.gmail_quote, .adL').forEach((n) => n.remove());
            const rich = !!own.querySelector('table, img, ul, ol, b, strong, i, em, u, font, h1, h2, h3, hr, a[href], [style*="background"], [style*="font-size"], [style*="color"]');
            const html = rich ? c.innerHTML : '';
            return { text, html: html.length <= 150000 ? html : '', imgs: html && html.length <= 150000 ? [...new Set(imgs)] : [] };
          })(),
          inl: [...e.querySelectorAll('.a3s img, .ii img')].map((i) => ({ url: i.currentSrc || i.src || '', name: i.getAttribute('data-image-name') || i.alt || '', w: i.naturalWidth || i.width || 0 })).filter((x) => /^https:\/\/mail\.google\.com\/mail\//.test(x.url) && /view=fimg|attid=/.test(x.url) && x.w >= 30).slice(0, 8),
          driveShape: [...e.querySelectorAll('*')].filter((n) => n.children.length === 0 && /^(Add to Drive|Download)$/i.test((n.innerText || '').trim())).slice(0, 2).map((n) => { const chain = []; for (let x = n; x && x !== e && chain.length < 8; x = x.parentElement) chain.push(x.tagName.toLowerCase() + '.' + String(x.className || '').split(' ').slice(0, 3).join('.') + '[' + x.getAttributeNames().filter((a) => !/^(class|style|id)$/.test(a)).join(',') + ']'); return chain.join(' < '); }),
          chipShape: [...e.querySelectorAll('.aQH, .aZo, .aSH')].slice(0, 3).map((c) => [c, ...c.querySelectorAll('*')].slice(0, 10).map((n) => n.tagName.toLowerCase() + '.' + String(n.className || '').split(' ').slice(0, 3).join('.') + '[' + n.getAttributeNames().filter((a) => !/^(class|style|id)$/.test(a)).join(',') + ']').join(' ')),
          atts: [...e.querySelectorAll('[download_url]')].map((a) => { const du = a.getAttribute('download_url') || ''; const i1 = du.indexOf(':'), i2 = du.indexOf(':', i1 + 1); return { mime: du.slice(0, i1), name: du.slice(i1 + 1, i2), url: du.slice(i2 + 1), sizeText: ((a.querySelector('.SaH, .aYp, .aQ3') || {}).innerText || '').trim() }; }).filter((x) => x.url && x.name) };
      });
      const pics = [...document.querySelectorAll('img.ajn[data-hovercard-id]')].map((i) => ({ e: i.getAttribute('data-hovercard-id'), p: i.src }));
      return { subject, msgs, pics };
    });
    if (DBG) for (const m of data.msgs) if (m.driveShape && m.driveShape.length && !(m.atts || []).length) console.log('    add-to-drive button without attachment:', JSON.stringify(m.driveShape));
    if (DBG) for (const m of data.msgs) if (m.chipShape && m.chipShape.length && !(m.atts || []).length) console.log('    chips without a download_url:', JSON.stringify(m.chipShape));
    lap('evaluated');
    return { subject: data.subject, msgs: data.msgs, pics: data.pics, me };
  }
  const mimeOf = (n) => { const e = (String(n || '').match(/\.(\w+)$/) || [])[1]; return ({ png: 'image/png', gif: 'image/gif', webp: 'image/webp', heic: 'image/heic', jpg: 'image/jpeg', jpeg: 'image/jpeg' })[String(e || '').toLowerCase()] || 'image/jpeg'; };
  const decName = (n) => { try { return decodeURIComponent(String(n)); } catch { return String(n); } };
  const sizeOf = (t) => { const m = String(t || '').match(/([\d.,]+)\s*([KMG]?)B?/i); if (!m) return 0; const n = parseFloat(m[1].replace(',', '.')) || 0; return Math.round(n * ({ K: 1024, M: 1048576, G: 1073741824 }[m[2].toUpperCase()] || 1)); };
  async function accountEmail() {
    if (accountEmail.v) return accountEmail.v;
    const label = await page.locator('a[aria-label*="Google Account"], [aria-label*="Google Account:"]').first().getAttribute('aria-label').catch(() => '');
    const m = String(label || '').match(/[\w.+-]+@[\w.-]+/);
    if (m) accountEmail.v = m[0].toLowerCase();
    return accountEmail.v || '';
  }

  // initial navigation (also detects "not signed in" immediately)
  await go('#inbox');
  const account = await accountEmail();
  const accountPic = await page.evaluate(() => (document.querySelector('a[aria-label*="Google Account"] img, img.gbii') || {}).src || '').catch(() => '');
  log(`web backend ready (${account || 'account unknown'})`);

  // ---- pictures inside messages: downloaded and made small here, because the phone cannot reach Google on the school Wi-Fi
  const getBytes = async (url, max = 6e6) => { const r = await ctx.request.get(url, { timeout: 12000, maxRedirects: 6 }); if (!r.ok()) throw new Error('picture ' + r.status()); const b = Buffer.from(await r.body()); if (b.length > max) throw new Error('picture too big'); return b; };
  const kindOf = (b) => (b[0] === 0xff && b[1] === 0xd8 ? 'image/jpeg' : b[0] === 0x89 && b[1] === 0x50 ? 'image/png' : b.toString('latin1', 0, 3) === 'GIF' ? 'image/gif' : b.toString('latin1', 8, 12) === 'WEBP' ? 'image/webp' : '');
  let labPage = null, labQ = Promise.resolve();
  const shrink = (uri) => { const step = async () => { if (!labPage || labPage.isClosed()) { labPage = await ctx.newPage(); } return labPage.evaluate(async (u) => { const i = new Image(); i.src = u; await i.decode(); const k = Math.min(1, 700 / i.naturalWidth); const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(i.naturalWidth * k)); c.height = Math.max(1, Math.round(i.naturalHeight * k)); c.getContext('2d').drawImage(i, 0, 0, c.width, c.height); return c.toDataURL('image/webp', 0.72); }, uri); }; const p = labQ.then(step, step); labQ = p.catch(() => {}); return p; };
  async function embed(urls) { // -> {address: data URI}, at most ~240 KB for one conversation
    const out = {}; let total = 0; const until = Date.now() + 9000;
    const got = await Promise.all(urls.slice(0, 24).map(async (u) => { try { const b = await getBytes(u); const kind = kindOf(b); if (!kind) return null; let uri = `data:${kind};base64,${b.toString('base64')}`; if (b.length > 24000) uri = await Promise.race([shrink(uri), sleep(Math.max(500, until - Date.now())).then(() => '')]); return uri ? [u, uri] : null; } catch { return null; } }));
    for (const g of got) if (g && total + g[1].length < 240000) { out[g[0]] = g[1]; total += g[1].length; }
    return out;
  }

  // Finds the row for a thread in whichever list shows it (the toolbar in an opened conversation is not usable headless;
  // the list toolbar, which appears once a row is ticked, is).
  async function rowFor(id) {
    for (const slug of ['inbox', 'sent', 'starred']) {
      if ((await page.evaluate(() => location.hash).catch(() => '')) !== HASH[slug]) { await go(HASH[slug]); await waitView(slug); }
      const row = page.locator(`tr.zA:visible:has([data-legacy-thread-id="${id}"])`).first();
      if (await row.count()) { await row.scrollIntoViewIfNeeded().catch(() => {}); return row; }
    }
    throw new Error('Thread not found');
  }
  async function listAction(id, label) {
    at('listAction ' + label);
    const row = await rowFor(id);
    await row.locator('div[role="checkbox"]').first().click({ timeout: 8000 });
    await sleep(500);
    const btn = page.locator(`div[role="button"][aria-label="${label}"]:visible`).first();
    if (/^(Archive|Mark as read|Mark as unread)$/.test(label) && !(await btn.count())) { await row.locator('div[role="checkbox"]').first().click().catch(() => {}); return; } // not in the inbox: already archived
    await btn.click({ timeout: 8000 });
    await sleep(900);
  }
  const toolbar = async (label, { confirm } = {}) => {
    const b = page.locator(`div[role="button"][aria-label="${label}"], div[role="button"][data-tooltip="${label}"]`).first();
    await b.click({ timeout: 8000 });
    await sleep(500);
    if (confirm) await page.locator(`button:has-text("${confirm}")`).first().click({ timeout: 2000 }).catch(() => {});
  };

  async function compose({ to, cc, bcc, subject, body }, p = page) {
    const ready = p.locator('div[role="dialog"]:has(input[name="subjectbox"]):visible').last();
    const waiting = (await ready.count().catch(() => 0)) > 0;
    const h = waiting ? '' : await p.evaluate(() => location.hash).catch(() => '');
    const onList = waiting || (h === '#inbox' || h === HASH.inbox) && (await p.locator('tr.zA:visible').count().catch(() => 0)) > 0;
    if (!onList) await go('#inbox', p);
    if (!waiting) await p.locator(COMPOSE_BTN).first().click();
    const dlg = waiting ? ready : p.locator('div[role="dialog"]').last();
    await dlg.waitFor();
    const toBox = dlg.locator('input[aria-label="To recipients"], textarea[name="to"], input[peoplekit-id]').first();
    if (to) { await toBox.fill(to); await p.keyboard.press('Enter'); }
    if (cc) { await dlg.locator('span[aria-label^="Add Cc"]').first().click().catch(() => {}); await dlg.locator('input[aria-label="Cc recipients" i], textarea[name="cc"]').first().fill(cc); await p.keyboard.press('Enter'); }
    if (bcc) {
      await dlg.locator('span[aria-label^="Add Bcc"]').first().click().catch(() => {});
      await dlg.locator('input[aria-label="Bcc recipients" i], textarea[name="bcc"]').first().fill(bcc);
      await p.keyboard.press('Enter');
    }
    await dlg.locator('input[name="subjectbox"]').fill(subject || '');
    await dlg.locator('div[aria-label="Message Body"], div[role="textbox"][g_editable="true"]').first().fill(body || '');
    return dlg;
  }
  // Presses Send, then WAITS for Gmail to confirm: its "Message sent" toast, or the composer closing. No confirmation = not sent:
  // the half-written message is left as a draft and the request is retried (never reported as sent).
  async function pressSendAndConfirm(sendBtn, p = page, op = {}) {
    at('send');
    const toast = p.locator('div[role="alert"]:has-text("Message sent"), span.bAq:has-text("Message sent")');
    const old = (await toast.count()) > 0; // still showing from the message before: then only the composer closing counts
    await sendBtn.waitFor({ timeout: 10000 });
    if (op.dead) throw new Error('given up');
    op.pressed = true; // from here on a retry could send it twice
    await sendBtn.click({ timeout: 10000 });
    const t0 = Date.now(); let asked = false, again = false;
    for (let i = 0; Date.now() - t0 < 25000; i++) {
      await sleep(200);
      if (!old && await toast.count()) { await sleep(150); return; }
      const open = await p.locator('div[aria-label="Message Body"]:visible, div[role="textbox"][g_editable="true"]:visible').count();
      if (!open && Date.now() - t0 > 900) { await sleep(250); return; }
      if (open && !again && Date.now() - t0 > 6000) { // the message is still open, so the click did not send it: Gmail's own shortcut
        again = true; at('send again');
        await p.locator('div[aria-label="Message Body"]:visible, div[role="textbox"][g_editable="true"]:visible').last().press('Control+Enter', { timeout: 4000 }).catch(() => {});
      }
      // read at once: a Playwright innerText() on a missing box waits 20 s, which missed the short "Message sent" note
      const err = await p.evaluate(() => [...document.querySelectorAll('div[role="alertdialog"], div.Kj-JD')].filter((d) => d.offsetParent !== null).map((d) => d.innerText || '').join(' ')).catch(() => '');
      if (err && !asked && /without (a |the )?(subject|text|attach)|forgot|did you mean to attach|send anyway/i.test(err)) { // Gmail asks back: the user already said "send"
        asked = true;
        await p.locator('div[role="alertdialog"]:visible, div.Kj-JD:visible').last().locator('button, [role="button"]').filter({ hasText: /^(OK|Send|Send anyway)$/i }).first().click({ timeout: 4000 }).catch(() => {});
        continue;
      }
      if (/couldn|not found|invalid|can.?t send|error/i.test(err)) { await p.keyboard.press('Escape').catch(() => {}); throw new Error('Gmail refused to send: ' + err.split('\n')[0].slice(0, 100)); }
    }
    log('send not confirmed:', JSON.stringify(await p.evaluate(() => { const v = (x) => [...document.querySelectorAll(x)].filter((n) => n.offsetParent !== null); return { composers: v('div[role="textbox"][g_editable="true"]').length, sendButtons: v('div[role="button"][aria-label^="Send"]').map((b) => b.getAttribute('aria-label').slice(0, 30)), dialogs: v('div[role="alertdialog"], div[role="dialog"]').length }; }).catch(() => 0)));
    await p.keyboard.press('Escape').catch(() => {});
    throw new Error('Timeout: Gmail did not confirm the send');
  }
  async function attachFiles(files, p = page) {
    if (!files || !files.length) return;
    at('attach');
    const input = p.locator('input[type="file"]').last();
    await input.setInputFiles(files.map((f) => f.path), { timeout: 30000 });
    const t0 = Date.now(), total = files.reduce((n, f) => n + f.size, 0);
    const stems = files.map((f) => f.name.replace(/\.[^.]*$/, '').slice(0, 10));
    for (;;) { // the attachment chips show up as soon as the upload starts...
      const text = await p.locator('body').innerText().catch(() => '');
      if (stems.every((x) => text.includes(x))) break;
      if (Date.now() - t0 > 60000) throw new Error('Gmail did not accept the attachment');
      await sleep(400);
    }
    await sleep(2000 + Math.round(total / 500000) * 1000); // ...so give the upload itself time to finish (about 0.5 MB/s, a safe pace)
  }
  async function pressSend(dlg, p, op) { await pressSendAndConfirm(dlg.locator('div[role="button"][aria-label^="Send"]').first(), p, op); }
  const stepper = (op) => { const t0 = Date.now(); let l = t0; const steps = []; op.steps = steps; return (name) => { const n = Date.now(); steps.push(`${name} ${n - l}`); l = n; }; };
  // ---- people search: Gmail's own recipient suggestions (includes the school directory), on a second tab so mail work is never blocked
  // three tabs share the work (each handles one query at a time), so the whole school directory can be crawled quickly
  const dirs = Array.from({ length: cfg.dirTabs || 3 }, () => ({ page: null, queue: Promise.resolve(), busy: 0 }));
  const dirRun = (fn) => { const d = dirs.reduce((a, b) => (b.busy < a.busy ? b : a)); d.busy++; const step = async () => { try { return await limit(fn(d), 75000, 'people tab'); } catch (e) { if (e.frozen) { const old = d.page; d.page = null; if (old) await shut(old); } throw e; } }; const p = d.queue.then(step, step); d.queue = p.catch(() => {}).then(() => { d.busy--; }); return p; };
  async function ensureDir(d) {
    if (d.page && !d.page.isClosed()) return d.page;
    d.page = await ctx.newPage(); d.page.setDefaultTimeout(15000);
    await d.page.goto(BASE + '?view=cm&fs=1', { waitUntil: 'domcontentloaded' });
    if (isLogin(d.page.url())) throw Object.assign(new Error('Not signed in to Gmail'), { fatal: true });
    await d.page.waitForSelector('input[peoplekit-id], textarea[name="to"], input[aria-label="To recipients"]', { timeout: 30000 });
    return d.page;
  }
  async function suggestOn(d, q) {
    const p = await ensureDir(d);
    const to = p.locator('input[peoplekit-id], textarea[name="to"], input[aria-label="To recipients"]').first();
    await to.fill(''); await to.pressSequentially(q, { delay: 35 });
    let last = -1, rows = [];
    for (let i = 0; i < 14; i++) {
      await sleep(250);
      rows = await p.evaluate(() => [...document.querySelectorAll('div.agJ[role="option"] .agH[data-hovercard-id]')].filter((e) => e.offsetParent !== null).map((e) => ({ e: e.getAttribute('data-hovercard-id'), n: e.getAttribute('data-name') || '', p: ((e.closest('[role="option"]') || e).querySelector('img.afH') || {}).src || '' })));
      if (i >= 3 && rows.length === last) break;
      last = rows.length;
    }
    await to.fill('');
    return rows.filter((r) => r.e && r.e.includes('@'));
  }
  // ---- live watcher: its own tab parked on the whole inbox; Gmail's Refresh button is pressed every couple of seconds and the rows read
  // straight away, so a new message is noticed in about 2-4 seconds without touching the busy main tab
  let watchPage = null, watchBorn = 0;
  async function ensureWatch() {
    if (watchPage && !watchPage.isClosed() && Date.now() - watchBorn < 30 * 60000) return watchPage;
    if (watchPage) await shut(watchPage);
    watchBorn = Date.now();
    watchPage = await limit(ctx.newPage(), 20000, 'new tab'); watchPage.setDefaultTimeout(15000);
    await watchPage.goto(BASE + HASH.inbox, { waitUntil: 'domcontentloaded' });
    if (isLogin(watchPage.url())) throw Object.assign(new Error('Not signed in to Gmail'), { fatal: true });
    await watchPage.waitForSelector('tr.zA', { timeout: 30000 }).catch(() => {});
    return watchPage;
  }
  let watchQ = Promise.resolve();
  const watchRun = (fn) => { const step = async () => { try { return await limit(fn(), 90000, 'inbox tab'); } catch (e) { if (e.frozen) { log('inbox tab froze, opening a fresh one'); const old = watchPage; watchPage = null; if (old) await shut(old); } throw e; } }; const p = watchQ.then(step, step); watchQ = p.catch(() => {}); return p; };
  // quick read of another box (Sent) on the watcher tab, then back to the inbox: lets a just-sent message show up in seconds
  async function quickBoxOnce(slug) {
    const p = await ensureWatch();
    await p.goto(BASE + HASH[slug], { waitUntil: 'domcontentloaded' });
    for (let i = 0; i < 20; i++) { await sleep(300); if (TITLES[slug] && TITLES[slug].test(await p.title().catch(() => ''))) break; }
    let prev = -1;
    for (let i = 0; i < 16; i++) { await sleep(350); const n = await p.evaluate(() => [...document.querySelectorAll('tr.zA')].filter((t) => t.offsetParent !== null).length).catch(() => 0); if (n > 0 && n === prev) break; prev = n; }
    const rows = await readRowsOn(p, 30);
    await p.goto(BASE + HASH.inbox, { waitUntil: 'domcontentloaded' }).catch(() => {});
    return rows.map((r) => rowToSummary(r, slug === 'sent' ? 'sent' : slug));
  }
  let watchN = 0;
  async function watchOnce() {
    const p = await ensureWatch();
    if (!/search\/in%3Ainbox$/.test(await p.evaluate(() => location.hash).catch(() => ''))) { await p.goto(BASE + HASH.inbox, { waitUntil: 'domcontentloaded' }); await sleep(2500); }
    if (watchN++ % 4 === 0) {
      await p.locator('div[role="button"][aria-label="Refresh"]:visible, div[role="button"][data-tooltip="Refresh"]:visible').first().click({ timeout: 4000 }).catch(() => {});
      await sleep(600);
    }
    return (await readRowsOn(p, Math.min(50, cfg.inboxMax))).map((r) => rowToSummary(r, 'inbox'));
  }
  // ---- tabs kept warm for one job each, so a send or a just-arrived message never waits for the mailbox scan:
  //   newTab: the composer is already open     replyTab / liveTab: parked on the inbox, one click away from a conversation
  function warmTab(park, { retry }) {
    let p = null, born = 0, used = 0, q = Promise.resolve();
    const ensure = async () => {
      if (p && !p.isClosed() && Date.now() - born > 40 * 60000 && Date.now() - used > 60000) { await shut(p); p = null; } // Gmail tabs grow without end
      if (!p || p.isClosed()) { p = await limit(ctx.newPage(), 20000, 'new tab'); p.setDefaultTimeout(20000); born = Date.now(); await park(p); }
      return p;
    };
    const step = async (fn) => {
      try { return await limit((async () => fn(await ensure()))(), 180000, 'warm tab'); }
      catch (e) {
        const old = p; p = null; if (old) await shut(old); if (e.frozen) log('a warm tab froze at ' + where);
        if (retry && crashed(e)) return limit((async () => fn(await ensure()))(), 120000, 'warm tab');
        throw e;
      } finally { used = Date.now(); }
    };
    const job = (fn) => { const r = q.then(() => step(fn)); q = r.catch(() => {}); return r; };
    return { run: (fn) => { const r = job(fn); r.then(() => job(park), () => job(async () => {})).catch(() => {}); return r; }, warm: () => job(async () => true).catch((e) => { log('warm tab', String(e.message).split('\n')[0].slice(0, 80)); return false; }) };
  }
  const parkInbox = async (p) => { if ((await p.evaluate(() => location.hash).catch(() => '')) !== HASH.inbox) { await go(HASH.inbox, p); await waitView('inbox', p); } };
  const parkComposer = async (p) => {
    if (!/mail\.google\.com/.test(p.url())) await go('#inbox', p);
    if (!(await p.locator('div[role="dialog"]:has(input[name="subjectbox"]):visible').count())) { await p.locator(COMPOSE_BTN).first().click(); await p.locator('input[name="subjectbox"]:visible').last().waitFor(); }
  };
  const newTab = warmTab(parkComposer, { retry: false }), replyTab = warmTab(parkInbox, { retry: false }), liveTab = warmTab(parkInbox, { retry: true });
  const discard = async (p) => { await p.locator('[aria-label^="Discard draft"]:visible').last().click({ timeout: 6000 }); await sleep(400); };

  let bgPage = null, bgBorn = 0, bgQ = Promise.resolve();
  const bgRun = (fn) => { const step = async () => { try { if (bgPage && Date.now() - bgBorn > 30 * 60000) { await shut(bgPage); bgPage = null; } if (!bgPage || bgPage.isClosed()) { bgBorn = Date.now(); bgPage = await limit(ctx.newPage(), 20000, 'new tab'); bgPage.setDefaultTimeout(20000); } return await limit(fn(bgPage), 150000, 'list tab'); } catch (e) { if (e.frozen && bgPage) { log('list tab froze at ' + where); await shut(bgPage); } if (crashed(e) || e.frozen) bgPage = null; throw e; } }; const p = bgQ.then(step, step); bgQ = p.catch(() => {}); return p; };
  // a row seen by a quick look (watcher / Sent) becomes the current knowledge about that conversation
  const remember = (list) => { for (const s of list) { const prev = rows.get(s.id); if (prev && s.flags[0] === 'sent' && prev.flags.includes('inbox')) { prev.flags = [...new Set([...prev.flags, 'sent'])]; continue; } rows.set(s.id, { ...s, flags: [...new Set([...s.flags, ...((prev && prev.flags) || [])])] }); } return list; };
  const ownPart = (b) => String(b || '').split(/\n\nOn .{5,120} wrote:\n/)[0].trimEnd(); // Gmail adds its own quote when replying

  return {
    name: 'web', account, accountPic,
    image: (url) => getBytes(url, 400000),
    listIds: () => bgRun(async (bg) => {
      const ids = new Map(), now = new Map();
      for (const [slug, , flag] of BOXES) {
        await go(HASH[slug], bg);
        await waitView(slug, bg);
        let attempt = 0;
        const max = Math.min(50, slug === 'inbox' ? cfg.inboxMax : slug === 'sent' ? cfg.sentMax : cfg.starMax);
        let rs = await readRowsOn(bg, max);
        // a half-loaded inbox must never be published (it would make real mail vanish): look again, and give up for this cycle if still short
        while (slug === 'inbox' && rs.length < 5 && (lastInbox >= 20) && attempt < 3) { attempt++; await sleep(3000); await go(HASH[slug], bg); await waitView(slug, bg); rs = await readRowsOn(bg, max); }
        if (slug === 'inbox' && rs.length < 5 && lastInbox >= 20) throw new Error('The inbox did not load completely - trying again next cycle');
        if (slug === 'inbox') lastInbox = rs.length;
        if (slug === 'inbox') unreadCount = rs.filter((r) => r.unread).length;
        // a conversation in two boxes keeps the first box's line (inbox before sent) and collects both flags
        for (const r of rs) { const s = rowToSummary(r, flag); const prev = now.get(r.id); if (prev) prev.flags = [...new Set([...prev.flags, ...s.flags])]; else now.set(r.id, s); }
      }
      for (const [id, s] of now) { rows.set(id, s); ids.set(id, s.h); }
      at('listIds done');
      return ids;
    }),
    warm: async () => { for (const t of [newTab, liveTab, replyTab]) for (let i = 0; i < 4; i++) { if (await t.warm()) break; await sleep(8000); } log('warm tabs ready'); }, // one after the other: together they overload the machine
    fetchThread: async (id, { live } = {}) => { const out = await (live ? liveTab.run : run)(async (tab) => {
      const t = await readThread(id, live ? tab : page);
      if (!t.msgs.length) throw new Error('Thread not found');
      const base = rows.get(id) || {};
      const msgs = t.msgs.map((m, i) => ({
        id: m.id || `${id}-${i}`, from: m.email ? `${m.name} <${m.email}>` : m.name, to: (m.to || []).join(', '), cc: '', subject: t.subject, date: Date.parse((m.date || '').replace(/ | /g, ' ')) || base.date || 0,
        msgid: '', refs: '', unread: false, labels: (t.me && m.email && m.email.toLowerCase() === t.me) ? ['SENT'] : ['INBOX'], text: (m.text || '').slice(0, 60000), html: m.html || '', atts: [...(m.atts || []), ...((m.inl || []).filter((x) => !(m.atts || []).some((a) => a.url === x.url)).map((x, i) => ({ name: x.name || ('image-' + (i + 1) + '.jpg'), mime: mimeOf(x.name), url: x.url, sizeText: '' })))].slice(0, 12).map((a) => ({ name: decName(a.name), mime: a.mime, url: a.url, size: sizeOf(a.sizeText) })), snippet: (m.text || '').replace(/\s+/g, ' ').slice(0, 100),
      }));
      const last = msgs[msgs.length - 1];
      if (keepUnread.has(id)) (live ? liveTab.run : run)((tab) => restoreUnread(id, live ? tab : page)).catch((e) => log('keep unread', String(e.message).split('\n')[0].slice(0, 80))); // reading it here must not mark it read
      const summary = { ...base, id, h: base.h || String(last.date), subject: t.subject || base.subject || '(no subject)', n: msgs.length, date: last.date || base.date || Date.now(), snippet: base.snippet || last.snippet, from: base.from || last.from, unread: !!base.unread, flags: base.flags || ['all'], att: !!base.att };
      return { summary, detail: { id, h: summary.h, c: summary.c || '', subject: summary.subject, msgs, flags: summary.flags, rev: 3 }, pics: t.pics || [], imgs: [...new Set([...t.msgs].reverse().flatMap((m) => m.imgs || []))] };
    });
      out.images = out.imgs.length ? await embed(out.imgs).catch(() => ({})) : {}; // outside the mail queue: other work goes on meanwhile
      return out; },
    unread: async () => unreadCount,
    summaryOf: (id) => rows.get(id),
    mark: (id, read) => (read && keepUnread.delete(id), run)(() => (read ? listAction(id, 'Mark as read').catch(() => {}) : listAction(id, 'Mark as unread'))),
    archive: (id) => run(() => listAction(id, 'Archive')),
    spam: (id) => run(() => listAction(id, 'Report spam')),
    download: (url) => run(async () => { const r = await ctx.request.get(url, { timeout: 90000, maxRedirects: 8 }); if (!r.ok()) throw new Error('Gmail answered ' + r.status() + ' for the attachment'); return Buffer.from(await r.body()); }),
    trash: (id) => run(() => listAction(id, 'Delete')),
    star: (id, on) => run(async () => {
      const row = await rowFor(id);
      const star = row.locator('span.aXw').first();
      const isOn = (await star.getAttribute('aria-label').catch(() => '')) === 'Starred';
      if (isOn !== !!on) { await star.click({ timeout: 8000 }); await sleep(800); }
    }),
    // op.gate (optional) is asked right before Send is pressed: true = the user tapped Undo, throw the draft away
    send: (op) => (op.threadId ? replyTab : newTab).run(async (p) => {
      if (op.threadId) {
        const lapS = stepper(op); await openThread(op.threadId, p, true); lapS('opened'); await p.waitForSelector('h2.hP:visible', { timeout: 15000 });
        const all = !!(op.cc && String(op.cc).trim());
        await p.locator(all ? 'span[role="link"][aria-label*="Reply all"], div[aria-label="Reply all"], [data-tooltip="Reply all"]' : 'span[role="link"]:has-text("Reply"), div[aria-label="Reply"], [data-tooltip="Reply"]').last().click({ timeout: 10000 });
        const box = p.locator('div[aria-label="Message Body"], div[role="textbox"][g_editable="true"]').last();
        await box.waitFor(); lapS('composer');
        await box.click();
        await box.fill(ownPart(op.body)); lapS('typed');
        await attachFiles(op.files, p); lapS('files');
        if (op.gate && await op.gate()) { await discard(p); return { cancelled: 1 }; }
        await pressSendAndConfirm(p.locator('div[role="button"][aria-label^="Send"]:visible').last(), p, op); lapS('sent');
        return { via: 'reply' };
      }
      const lapS = stepper(op);
      const dlg = await compose(op, p); lapS('typed');
      await attachFiles(op.files, p); lapS('files');
      if (op.gate && await op.gate()) { await discard(p); return { cancelled: 1 }; }
      await pressSend(dlg, p, op); lapS('sent');
      return { via: 'compose' };
    }),
    search: (q) => run(async () => {
      await go('#search/' + encodeURIComponent(q));
      for (let i = 0; i < 40 && !/search/i.test(await page.title()); i++) await sleep(250);
      await sleep(1500);
      return (await readRows(25)).map((r) => rowToSummary(r, 'all'));
    }),
    suggest: (q) => dirRun(async (d) => { try { return await suggestOn(d, q); } catch (e) { if (crashed(e)) { d.page = null; return suggestOn(d, q); } throw e; } }),
    watch: () => watchRun(async () => { try { return remember(await watchOnce()); } catch (e) { if (crashed(e)) watchPage = null; throw e; } }),
    quick: (slug) => watchRun(async () => { try { return remember(await quickBoxOnce(slug)); } catch (e) { if (crashed(e)) watchPage = null; throw e; } }),
    _progress: () => lastProgress,
    _where: () => `${where}; url=${(() => { try { return page.url().replace(/\/mail\/u\/0\/?/, '/').slice(0, 70); } catch { return '?'; } })()}`,
    close: () => ctx.close(),
    _page: page, _shot: shot,
  };
}
