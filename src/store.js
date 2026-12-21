// Mail state: talks to iCloud, keeps a local cache (so the app opens instantly and works offline), queues requests.
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, Platform } from 'react-native';
import * as Notifications from 'expo-notifications';
import * as Haptics from 'expo-haptics';
import * as FS from 'expo-file-system/legacy';
import { appendOps, readList, readState, readThread, readSearch, readGlobal, canUse, putBlob, getBlob } from './cloudcore';
import { K, cfgFromSeed, fill, getImages, getThread, isFresh, jget, jset, live, loadPeople, people, putThread, sleep, syncPeople, threads, warmMemory } from './sync';
import { uid } from './util';
import * as demo from './demo';

if (Platform.OS !== 'web') {
  Notifications.setNotificationHandler({ handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldShowAlert: true, shouldPlaySound: true, shouldSetBadge: true }) });
}
/** What the notification library would send to Expo's server to register this device, captured instead of sent: on a Wi-Fi that only
 *  allows Apple that server is unreachable, so the PC (which can reach it) makes the registration on the device's behalf. */
async function captureExpoRegistration() {
  const real = global.fetch;
  let body = null;
  global.fetch = (url, init) => {
    if (String((url && url.url) || url).includes('push/getExpoPushToken')) { body = init && init.body ? String(init.body) : null; return Promise.reject(new Error('kept for the PC')); }
    return real(url, init);
  };
  try { await Promise.race([Notifications.getExpoPushTokenAsync(), sleep(15000)]); } catch { /* expected: the request was kept */ } finally { global.fetch = real; }
  try { const j = JSON.parse(body); return j && j.deviceToken && j.deviceId ? j : null; } catch { return null; }
}

const Ctx = createContext(null);
export const useMail = () => useContext(Ctx);

const ago = (ms) => Date.now() - (ms || 0);
export function MailProvider({ children }) {
  const cfg = useMemo(cfgFromSeed, []);
  const [list, setList] = useState([]);
  const [status, setStatus] = useState(null);       // last pl-state
  const [net, setNet] = useState({ ok: true, err: '', at: 0, busy: false }); // can this device reach iCloud?
  const [pending, setPending] = useState([]);       // requests not yet acknowledged by the bridge [{op, sent}]
  const [failed, setFailed] = useState([]);         // requests the bridge refused [{op, err}]
  const [contacts, setContacts] = useState([]);   // people directory [{e,n,c}] for recipient suggestions
  const [localSent, setLocalSent] = useState([]);  // stubs for messages Gmail has just confirmed, shown in Sent until the real list has them
  const [sends, setSends] = useState([]);          // messages being sent [{id,to,status:'sending'|'sent'|'failed',err}]
  const [over, setOver] = useState({});             // optimistic overrides {threadId: {unread?,flags?,gone?}}
  const R = useRef({ cver: 0, ver: 0, pending: [], failed: [], busy: false, cfg, handled: {} });
  R.current.pending = pending; R.current.failed = failed;
  const [pics, setPics] = useState({});              // profile pictures {email: data URI}
  const [savedN, setSavedN] = useState(0);           // grows when conversations were saved (attachment names in the list, Files tab)
  const savedSoon = useRef(null);
  const noteSaved = () => { if (!savedSoon.current) savedSoon.current = setTimeout(() => { savedSoon.current = null; setSavedN((n) => n + 1); }, 400); };
  const [pushOff, setPushOff] = useState(false);     // iOS does not let this app show notifications
  const [drafts, setDrafts] = useState([]);          // unfinished messages, kept on this device
  const [prefs, setPrefsState] = useState({ undo: true });
  const prefsRef = useRef(prefs); prefsRef.current = prefs;
  const setPref = useCallback((k, v) => setPrefsState((p) => { const n = { ...p, [k]: v }; jset(K.prefs, n); return n; }), []);
  const listRef = useRef([]); listRef.current = list;
  const [outbox, setOutbox] = useState([]);          // my replies shown in their conversation at once [{id,th,msg,failed}]
  const [, bump] = useState(0);

  // ---- load cache
  useEffect(() => { if (demo.isDemo()) { setList(demo.list); setStatus(demo.status); setContacts(demo.contacts); setPics(demo.pics); setDrafts(demo.drafts); return; } (async () => {
    const [l, v, p, f, s, ct] = await Promise.all([jget(K.list, []), jget(K.ver, 0), jget(K.pend, []), jget(K.failed, []), jget(K.status, null), jget(K.contacts, { ver: 0, items: [] })]);
    // saved conversations go into memory at start, so opening one never waits
    warmMemory(noteSaved);
    loadPeople().then(() => setPics({ ...people }));
    jget(K.drafts, []).then(setDrafts); jget(K.prefs, null).then((p) => p && setPrefsState(p));
    R.current.ver = v; R.current.cver = ct.ver || 0; setContacts(ct.items || []); setFailed((f0) => f0.filter((x) => Date.now() - (x.op.ts || 0) < 1800000)); setList(l); setPending(p); setFailed(f); setStatus(s);
  })(); }, []);
  useEffect(() => { jset(K.pend, pending); }, [pending]);
  useEffect(() => { jset(K.failed, failed); }, [failed]);

  const peekThread = useCallback((id) => (demo.isDemo() ? demo.thread(id) : threads[id] || null), []);
  const saveDraft = useCallback((d) => setDrafts((cur) => { const n = [{ ...d, ts: Date.now() }, ...cur.filter((x) => x.id !== d.id)].slice(0, 30); if (!demo.isDemo()) jset(K.drafts, n); return n; }), []);
  const dropDraft = useCallback((id) => setDrafts((cur) => { const n = cur.filter((x) => x.id !== id); if (!demo.isDemo()) jset(K.drafts, n); return n; }), []);

  // keep copies of everything in the list on the device, in the background
  const filling = useRef(false);
  const fillNow = useCallback(async (opt = {}) => {
    if (filling.current || demo.isDemo() || !canUse(cfg)) return 0;
    filling.current = true;
    try { return await fill(cfg, listRef.current, { onSaved: noteSaved, ...opt }); } catch { return 0; } finally { filling.current = false; }
  }, [cfg]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (demo.isDemo() || !list.length) return undefined;
    const run = () => { if (AppState.currentState === 'active') fillNow(); };
    run();
    const t = setInterval(run, 8000);
    return () => clearInterval(t);
  }, [list, fillNow]);

  // ---- the refresh cycle: state -> list when its version changed -> flush queued requests
  const flushing = useRef(false);
  const flush = useCallback(async () => {
    if (flushing.current) return;
    const todo = R.current.pending.filter((p) => !p.sent);
    if (!todo.length || !canUse(R.current.cfg)) return;
    flushing.current = true;
    try {
      await appendOps(R.current.cfg, todo.map((p) => p.op), Object.keys(R.current.handled));
      const ids = new Set(todo.map((p) => p.op.id));
      setPending((cur) => cur.map((p) => (ids.has(p.op.id) ? { ...p, sent: true } : p)));
      setSends((cur) => cur.map((s) => (ids.has(s.id) && s.status === 'sending' ? { ...s, status: 'queued' } : s)));
    } finally { flushing.current = false; }
  }, []);

  const refresh = useCallback(async () => {
    const c = R.current;
    if (demo.isDemo()) return;
    if (!canUse(c.cfg) || c.busy) return;
    c.busy = true; setNet((n) => ({ ...n, busy: true }));
    try {
      const st = await readState(c.cfg);
      if (st) {
        c.handled = st.handled || {};
        setStatus(st); jset(K.status, st);
        if (st.ver && st.ver !== c.ver) {
          const { items, ver } = await readList(c.cfg, 'pl-list', st.parts);
          c.ver = ver; setList(items); jset(K.list, items); jset(K.ver, ver); setOver((o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, v.gone && Date.now() - (v.goneAt || 0) < 180000 ? v : v.unreadAt && Date.now() - v.unreadAt < 40000 ? { unread: v.unread, unreadAt: v.unreadAt } : null]).filter(([, v]) => v)));
        }
        if (st.cver && st.cver !== c.cver) { // the people directory changed
          try { const { items, ver } = await readList(c.cfg, 'pl-contacts', st.cparts); c.cver = ver; setContacts(items); jset(K.contacts, { ver, items }); } catch { /* try next round */ }
        }
        if (st.av && !c.avBusy) { c.avBusy = true; syncPeople(c.cfg, st.av).then((any) => { if (any) setPics({ ...people }); }).catch(() => {}).finally(() => { c.avBusy = false; }); }
        if (Platform.OS !== 'web' && st.unread !== c.badge && (st.unread || AppState.currentState === 'active')) { c.badge = st.unread; /* 0 also clears the notification list, so never in the background */ Notifications.setBadgeCountAsync(st.unread || 0).catch(() => {}); }
        // requests the bridge has answered
        const h = st.handled || {};
        setSends((cur) => {
          const fresh = cur.filter((s) => !s.threadId && (s.status === 'sending' || s.status === 'queued') && h[s.id] && h[s.id].ok);
          const lost = cur.filter((s) => s.threadId && h[s.id] && !h[s.id].ok).map((s) => s.id);
          const gone = cur.filter((s) => s.threadId && h[s.id] && h[s.id].ok && s.status !== 'sent').map((s) => s.id);
          if (gone.length) setOutbox((o) => o.map((x) => (gone.includes(x.id) ? { ...x, sent: true } : x)));
          if (lost.length) setOutbox((o) => o.filter((x) => !lost.includes(x.id)));
          if (fresh.length) setLocalSent((l) => [...l, ...fresh.map((s) => ({ id: 'local-' + s.id, h: 'local', subject: s.subject || '(no subject)', from: s.to || '', snippet: String(s.body || '').replace(/\s+/g, ' ').slice(0, 100), date: Date.now(), unread: false, n: 1, flags: ['sent'], att: false }))]);
          return cur.map((s) => (['sending', 'queued', 'undoing'].includes(s.status) && h[s.id] ? { ...s, status: h[s.id].ok ? 'sent' : h[s.id].cancelled ? 'undone' : 'failed', late: s.status === 'undoing' && h[s.id].ok, err: h[s.id].err } : s));
        });
        const done = R.current.pending.filter((p) => h[p.op.id]);
        if (done.length) {
          setPending((cur) => cur.filter((p) => !h[p.op.id]));
          const bad = done.filter((p) => !h[p.op.id].ok && !h[p.op.id].cancelled).map((p) => ({ op: p.op, err: h[p.op.id].err || 'Failed' }));
          if (bad.length) { setFailed((cur) => [...cur, ...bad]); Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => {}); }
        }
        // a request whose answer fell out of the bridge's record (older than its list) is certainly old: drop it
        setPending((cur) => cur.filter((p) => !(p.sent && ago(p.op.ts) > 2 * 86400000)));
      }
      await flush();
      setNet({ ok: true, err: '', at: Date.now(), busy: false });
    } catch (e) {
      setNet({ ok: false, err: String(e.message || e).slice(0, 120), at: Date.now(), busy: false });
    } finally { c.busy = false; }
  }, [flush]);

  useEffect(() => {
    refresh();
    let stop = false, timer;
    const loop = async () => { // the small state record is read every ~1.5 s (0.6 s while a request is in flight)
      if (stop) return;
      if (AppState.currentState === 'active') await refresh();
      const busy = R.current.pending.length > 0;
      timer = setTimeout(loop, busy ? 450 : 1200);
    };
    timer = setTimeout(loop, 1500);
    const sub = AppState.addEventListener('change', (s) => { if (s === 'active') refresh(); });
    return () => { stop = true; clearTimeout(timer); sub.remove(); };
  }, [refresh]);

  // ---- requests
  const enqueue = useCallback((op, optimistic) => {
    const full = { id: uid(), ts: Date.now(), ...op };
    setPending((cur) => [...cur, { op: full, sent: false }]);
    if (optimistic) setOver((o) => ({ ...o, [optimistic.id]: { ...(o[optimistic.id] || {}), ...optimistic.patch } }));
    setTimeout(() => { flush(); refresh(); }, 30); // upload now, then look for the answer
    return full.id;
  }, [refresh, flush]);

  // archive/delete wait 5 s so "Undo" is real: the row disappears at once, the request is only sent when the time is up
  const [undo, setUndo] = useState(null);
  const timers = useRef({});
  const undoRef = useRef(null); undoRef.current = undo;
  const defer = useCallback((op, label, id) => {
    setOver((o) => ({ ...o, [id]: { ...(o[id] || {}), gone: op.t === 'trash' ? 'trash' : 'archive', goneAt: Date.now() } }));
    const key = uid();
    timers.current[key] = setTimeout(() => { delete timers.current[key]; setUndo((u) => (u && u.key === key ? null : u)); enqueue(op); }, 5000);
    setUndo({ key, label, id });
  }, [enqueue]);
  const undoLast = useCallback(() => {
    const u = undoRef.current; if (!u) return;
    clearTimeout(timers.current[u.key]); delete timers.current[u.key];
    setOver((o) => { const n = { ...o }; const c = { ...(n[u.id] || {}) }; delete c.gone; delete c.goneAt; n[u.id] = c; return n; });
    setUndo(null);
  }, []);
  // while the app is in the background (a notification woke it): list, the new conversation, its pictures
  useEffect(() => {
    if (demo.isDemo() || !canUse(cfg)) return undefined;
    live.sync = async (want, until) => {
      await refresh(); await sleep(60);
      let n = await fillNow({ max: 40, first: want ? [want] : [], until });
      while (want && Date.now() < until - 3000 && !isFresh(await getThread(want), listRef.current.find((t) => t.id === want))) { await sleep(1500); await refresh(); await sleep(60); n += await fillNow({ max: 6, first: [want], until }); }
      return n > 0;
    };
    return () => { live.sync = null; };
  }, [cfg, refresh, fillNow]);

  const stopped = useRef({}); // sends undone before their attachments were up
  const uploadSend = useCallback(async (id, op, files) => { // the attachments go to iCloud first, then the send request that names them
    try {
      const att = [];
      for (let i = 0; i < files.length; i++) {
        const b64 = await FS.readAsStringAsync(files[i].uri, { encoding: 'base64' });
        const { parts } = await putBlob(R.current.cfg, id + '-' + i, b64);
        att.push({ key: id + '-' + i, name: files[i].name, mime: files[i].mime, size: files[i].size || 0, parts });
      }
      if (stopped.current[id]) { setSends((c) => c.map((x) => (x.id === id ? { ...x, status: 'undone' } : x))); return; }
      enqueue({ id, t: 'send', ...op, undo: prefsRef.current.undo, att });
      setSends((c) => c.map((x) => (x.id === id ? { ...x, uploading: false } : x)));
    } catch (e) { setSends((c) => c.map((x) => (x.id === id ? { ...x, status: 'failed', err: 'Could not upload the attachment: ' + String(e.message || e).slice(0, 80) } : x))); }
  }, [enqueue]);
  const openAttachment = useCallback(async (a, onStatus = () => {}, key = '') => {
    if (demo.isDemo()) throw new Error('Attachments are not available in the preview');
    const clean = (x) => String(x || '').replace(/[^\w.\- ]+/g, '_');
    const dir = key ? FS.documentDirectory + 'att/' + clean(key).slice(-80) + '/' : FS.cacheDirectory;
    const saved = dir + (key ? '' : Date.now() + '-') + clean(a.name || 'attachment');
    if (key) { const i = await FS.getInfoAsync(saved).catch(() => null); if (i && i.exists) return { uri: saved, mime: a.mime || '', name: clean(a.name || 'attachment') }; }
    const id = enqueue({ t: 'att', url: a.url, name: a.name, mime: a.mime });
    onStatus('Downloading…');
    let h = null;
    for (let i = 0; i < 160 && !h; i++) { await sleep(600); h = R.current.handled[id]; }
    if (!h) throw new Error('No answer from the server');
    if (!h.ok) throw new Error(h.err || 'Could not get the attachment');
    onStatus('Downloading…');
    const b64 = await getBlob(R.current.cfg, id, h.parts, (n, m) => onStatus('Downloading ' + n + '/' + m + '…'));
    if (key) await FS.makeDirectoryAsync(dir, { intermediates: true }).catch(() => {});
    await FS.writeAsStringAsync(saved, b64, { encoding: 'base64' });
    return { uri: saved, mime: h.mime || a.mime || '', name: clean(a.name || 'attachment') };
  }, [enqueue]);

  const act = useMemo(() => ({
    markRead: (id, read) => enqueue({ t: 'mark', th: id, read }, { id, patch: { unread: !read, unreadAt: Date.now() } }),
    archive: (id) => defer({ t: 'archive', th: id }, 'Conversation archived', id),
    trash: (id) => defer({ t: 'trash', th: id }, 'Moved to Trash', id),
    archiveNow: (id) => enqueue({ t: 'archive', th: id }, { id, patch: { gone: 'archive', goneAt: Date.now() } }),
    trashNow: (id) => enqueue({ t: 'trash', th: id }, { id, patch: { gone: 'trash', goneAt: Date.now() } }),
    spam: (id) => enqueue({ t: 'spam', th: id }, { id, patch: { gone: 'archive', goneAt: Date.now() } }),
    star: (id, on) => enqueue({ t: 'star', th: id, on }, { id, patch: { star: on } }),
    send: (m) => { const { files = [], draft, ...rest } = m; let id; if (files.length && !demo.isDemo()) { id = uid(); uploadSend(id, rest, files); } else id = enqueue({ t: 'send', ...rest, undo: prefsRef.current.undo }); setSends((c) => [...c, { id, at: Date.now(), undo: prefsRef.current.undo, draft: draft || m, to: m.to || m.bcc, subject: m.subject, body: m.body, status: 'sending', threadId: m.threadId, uploading: files.length > 0 && !demo.isDemo() }]);
      if (m.threadId) { const text = String(m.body || '').split(/\n\nOn .{5,120} wrote:\n/)[0].trim(); setOutbox((o) => [...o, { id, th: m.threadId, msg: { id: 'local-' + id, from: 'me', to: m.to || '', cc: m.cc || '', date: Date.now(), labels: ['SENT'], text, snippet: text.replace(/\s+/g, ' ').slice(0, 100), atts: [] } }]); }
      if (demo.isDemo()) setTimeout(() => { setOutbox((o) => o.map((x) => (x.id === id ? { ...x, sent: true } : x))); setSends((c) => c.map((x) => (x.id === id && x.status !== 'undone' ? { ...x, status: 'sent' } : x))); }, 5000); return id; },
    undoSend: (s) => { setOutbox((o) => o.filter((x) => x.id !== s.id)); if (demo.isDemo()) { setSends((c) => c.map((x) => (x.id === s.id ? { ...x, status: 'undone' } : x))); return; } stopped.current[s.id] = 1; setSends((c) => c.map((x) => (x.id === s.id ? { ...x, status: 'undoing' } : x))); if (!s.uploading) enqueue({ t: 'cancel', ref: s.id }); },
    syncNow: () => enqueue({ t: 'refresh' }),
    diag: (msg) => { if (!demo.isDemo()) enqueue({ t: 'diag', msg: String(msg).slice(0, 160) }); }, // lets the server log what this phone is doing (troubleshooting)
    pushTest: () => enqueue({ t: 'pushtest' }),
  }), [enqueue, defer, uploadSend]);

  // ---- conversations: cache first, then iCloud; when the bridge has not written it yet, ask for it and wait
  const loadThread = useCallback(async (id, { signal, onData = () => {} } = {}) => {
    if (demo.isDemo()) { if (/[?&]slow/.test(location.search)) await sleep(20000); return demo.thread(id); } // ?slow: preview of the loading screen
    const sum = () => listRef.current.find((x) => x.id === id);
    let best = await getThread(id);
    if (best) onData(best);
    if (isFresh(best, sum())) return best;
    let asked = false;
    for (let i = 0; i < 70; i++) {
      if (signal && signal.aborted) return best;
      try {
        const t = await readThread(R.current.cfg, id);
        if (t && (!best || t.h !== best.h || t.c !== best.c || (t.rev || 0) > (best.rev || 0) || (t.msgs || []).length > (best.msgs || []).length)) { best = t; putThread(id, t); noteSaved(); onData(t); }
        if (isFresh(t, sum())) return t;
      } catch { /* try again */ }
      if (!asked && (!best || i >= 2)) { asked = true; enqueue({ t: 'open', th: id }); } // the server may already be writing it
      if (best && i >= 20) return best;
      await sleep(i < 10 ? 500 : 1000);
    }
    return best;
  }, [enqueue]);

  const loadImages = useCallback((id, d) => (demo.isDemo() ? Promise.resolve(null) : getImages(R.current.cfg, id, d).catch(() => null)), []);

  const search = useCallback(async (q, signal) => {
    const id = enqueue({ t: 'search', q });
    for (let i = 0; i < 70; i++) {
      if (signal && signal.aborted) return null;
      await new Promise((r) => setTimeout(r, 1000));
      try {
        const r = await readSearch(R.current.cfg, id);
        if (r) return r;
        const h = R.current.handled[id];
        if (h && !h.ok) throw new Error(h.err || 'Search failed');
      } catch (e) { if (/Search failed|Failed/.test(String(e.message))) throw e; }
    }
    return null;
  }, [enqueue]);

  // ---- notifications: ask permission, get this device's push address (through the PC when Expo is unreachable), tell the PC
  useEffect(() => {
    if (Platform.OS === 'web' || !cfg || demo.isDemo()) return;
    (async () => {
      try {
        const p = await Notifications.requestPermissionsAsync();
        setPushOff(!p.granted);
        const i = p.ios || {}, said = `notifications ${p.granted ? 'allowed' : 'OFF'} status=${i.status} alert=${i.allowsAlert} style=${i.alertStyle} lock=${i.allowsDisplayOnLockScreen} center=${i.allowsDisplayInNotificationCenter} sound=${i.allowsSound}`;
        if ((await jget('pl.pushSaid', '')) !== said) { enqueue({ t: 'diag', msg: said }); jset('pl.pushSaid', said); }
        if (!p.granted) return;
        let token = await jget('pl.pushToken', '');
        try { token = (await Promise.race([Notifications.getExpoPushTokenAsync(), sleep(8000).then(() => { throw new Error('no answer'); })])).data || token; jset('pl.pushToken', token); } catch { /* that server is blocked here */ }
        const last = await jget('pl.pushAt', 0);
        if (token) { if ((await jget('pl.pushReg', '')) !== token || Date.now() - last > 6 * 3600000) { enqueue({ t: 'push', token }); jset('pl.pushReg', token); jset('pl.pushAt', Date.now()); } return; }
        const reg = await captureExpoRegistration();
        if (reg && (reg.deviceToken !== (await jget('pl.pushRelay', '')) || Date.now() - last > 6 * 3600000)) { enqueue({ t: 'pushreg', body: reg }); jset('pl.pushRelay', reg.deviceToken); jset('pl.pushAt', Date.now()); }
      } catch { /* notifications stay off */ }
    })();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- people: instant local matches; "search the directory" asks the PC for fresh suggestions and merges them in
  const suggestRemote = useCallback(async (q) => {
    const id = enqueue({ t: 'suggest', q });
    for (let i = 0; i < 35; i++) {
      await new Promise((r) => setTimeout(r, 800));
      try {
        const rows = await readGlobal(R.current.cfg, id);
        if (rows) { setContacts((cur) => { const m = new Map(cur.map((x) => [x.e, x])); rows.forEach((r) => m.set(r.e, { ...(m.get(r.e) || { c: 0 }), ...r })); const out = [...m.values()]; jset(K.contacts, { ver: R.current.cver, items: out }); return out; }); return rows; }
      } catch { /* retry */ }
    }
    return null;
  }, [enqueue]);

  const bare = (s) => String(s || '').replace(/^\s*((re|fwd?):\s*)+/i, '').trim().toLowerCase();
  // ---- derived view of the list (optimistic overrides applied)
  const visible = useMemo(() => [...localSent.filter((l) => Date.now() - l.date < 90000 && !list.some((t) => (t.flags || []).includes('sent') && bare(t.subject) === bare(l.subject) && t.date >= l.date - 180000)), ...list].map((t) => {
    const o = over[t.id]; if (!o) return t;
    const flags = o.star === undefined ? t.flags : (o.star ? [...new Set([...(t.flags || []), 'star'])] : (t.flags || []).filter((f) => f !== 'star'));
    const fl = o.gone === 'archive' ? flags.filter((f) => f !== 'inbox') : flags;
    return { ...t, unread: o.unread === undefined ? t.unread : o.unread, flags: fl, trashed: o.gone === 'trash' };
  }).filter((t) => !t.trashed), [list, over, localSent]);

  const online = demo.isDemo() || !!(status && ago(status.ts) < 150000);
  const value = { contacts, suggestRemote, sends, clearSend: (id) => setSends((c) => c.filter((s) => s.id !== id)), cfg: cfg || (demo.isDemo() ? { demo: 1 } : null), list: visible, status, net, online, pending, failed, dismissFailed: (id) => setFailed((c) => c.filter((f) => f.op.id !== id)),
    retryFailed: (f) => { setFailed((c) => c.filter((x) => x.op.id !== f.op.id)); { const { id, ts, ...rest } = f.op; enqueue(rest); }; },
    undo, undoLast, openAttachment, outbox, peekThread, loadImages, pics, savedN, pushOff, drafts, saveDraft, dropDraft, prefs, setPref,
    refresh, act, loadThread, search, bump: () => bump((x) => x + 1) };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
