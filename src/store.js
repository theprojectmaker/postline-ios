// Mail state: talks to iCloud, keeps a local cache (so the app opens instantly and works offline), queues requests.
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, Platform } from 'react-native';
import * as Notifications from 'expo-notifications';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Haptics from 'expo-haptics';
import { SEED } from './seed';
import * as FS from 'expo-file-system/legacy';
import { appendOps, readList, readState, readThread, readSearch, readGlobal, canUse, putBlob, getBlob } from './cloudcore';
import { uid } from './util';
import * as demo from './demo';

const DETAIL_REV = 2; // saved conversations older than this may hold Gmail's "Scanning for viruses" placeholder instead of the attachment
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
if (Platform.OS !== 'web') {
  Notifications.setNotificationHandler({ handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldShowAlert: true, shouldPlaySound: true, shouldSetBadge: false }) });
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

export const cfgFromSeed = () => { try { const s = SEED ? JSON.parse(SEED) : null; return s && s.container ? s : null; } catch { return null; } };
const K = { contacts: 'pl.contacts', list: 'pl.list', ver: 'pl.ver', pend: 'pl.pending', failed: 'pl.failed', status: 'pl.status', th: 'pl.th.' , ths: 'pl.thidx' };
const jget = async (k, d) => { try { const v = await AsyncStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } };
const jset = (k, v) => AsyncStorage.setItem(k, JSON.stringify(v)).catch(() => {});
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
  const threads = useRef({});                        // conversation cache {id: detail}
  const [, bump] = useState(0);

  // ---- load cache
  useEffect(() => { if (demo.isDemo()) { setList(demo.list); setStatus(demo.status); setContacts(demo.contacts); return; } (async () => {
    const [l, v, p, f, s, ct] = await Promise.all([jget(K.list, []), jget(K.ver, 0), jget(K.pend, []), jget(K.failed, []), jget(K.status, null), jget(K.contacts, { ver: 0, items: [] })]);
    R.current.ver = v; R.current.cver = ct.ver || 0; setContacts(ct.items || []); setFailed((f0) => f0.filter((x) => Date.now() - (x.op.ts || 0) < 1800000)); setList(l); setPending(p); setFailed(f); setStatus(s);
  })(); }, []);
  useEffect(() => { jset(K.pend, pending); }, [pending]);
  useEffect(() => { jset(K.failed, failed); }, [failed]);

  const stash = (id, d) => { threads.current[id] = d; AsyncStorage.setItem(K.th + id, JSON.stringify(d)).catch(() => {});
    jget(K.ths, []).then((ix) => { const n = [id, ...ix.filter((x) => x !== id)]; n.slice(40).forEach((x) => AsyncStorage.removeItem(K.th + x).catch(() => {})); jset(K.ths, n.slice(0, 40)); }); };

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
          c.ver = ver; setList(items); jset(K.list, items); jset(K.ver, ver); setOver((o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v.gone && Date.now() - (v.goneAt || 0) < 180000)));
        }
        if (st.cver && st.cver !== c.cver) { // the people directory changed
          try { const { items, ver } = await readList(c.cfg, 'pl-contacts', st.cparts); c.cver = ver; setContacts(items); jset(K.contacts, { ver, items }); } catch { /* try next round */ }
        }
        // requests the bridge has answered
        const h = st.handled || {};
        setSends((cur) => {
          const fresh = cur.filter((s) => (s.status === 'sending' || s.status === 'queued') && h[s.id] && h[s.id].ok);
          if (fresh.length) setLocalSent((l) => [...l, ...fresh.map((s) => ({ id: 'local-' + s.id, h: 'local', subject: s.subject || '(no subject)', from: s.to || '', snippet: String(s.body || '').replace(/\s+/g, ' ').slice(0, 100), date: Date.now(), unread: false, n: 1, flags: ['sent'], att: false }))]);
          return cur.map((s) => ((s.status === 'sending' || s.status === 'queued') && h[s.id] ? { ...s, status: h[s.id].ok ? 'sent' : 'failed', err: h[s.id].err } : s));
        });
        const done = R.current.pending.filter((p) => h[p.op.id]);
        if (done.length) {
          setPending((cur) => cur.filter((p) => !h[p.op.id]));
          const bad = done.filter((p) => !h[p.op.id].ok).map((p) => ({ op: p.op, err: h[p.op.id].err || 'Failed' }));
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
      timer = setTimeout(loop, busy ? 600 : 1500);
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
  const uploadSend = useCallback(async (id, op, files) => { // the attachments go to iCloud first, then the send request that names them
    try {
      const att = [];
      for (let i = 0; i < files.length; i++) {
        const b64 = await FS.readAsStringAsync(files[i].uri, { encoding: 'base64' });
        const { parts } = await putBlob(R.current.cfg, id + '-' + i, b64);
        att.push({ key: id + '-' + i, name: files[i].name, mime: files[i].mime, size: files[i].size || 0, parts });
      }
      enqueue({ id, t: 'send', ...op, att });
      setSends((c) => c.map((x) => (x.id === id ? { ...x, uploading: false } : x)));
    } catch (e) { setSends((c) => c.map((x) => (x.id === id ? { ...x, status: 'failed', err: 'Could not upload the attachment: ' + String(e.message || e).slice(0, 80) } : x))); }
  }, [enqueue]);
  const openAttachment = useCallback(async (a, onStatus = () => {}) => {
    if (demo.isDemo()) throw new Error('Attachments are not available in the preview');
    const id = enqueue({ t: 'att', url: a.url, name: a.name, mime: a.mime });
    onStatus('Fetching from Gmail…');
    let h = null;
    for (let i = 0; i < 160 && !h; i++) { await sleep(600); h = R.current.handled[id]; }
    if (!h) throw new Error('No answer from the server');
    if (!h.ok) throw new Error(h.err || 'Could not get the attachment');
    onStatus('Downloading…');
    const b64 = await getBlob(R.current.cfg, id, h.parts, (n, m) => onStatus('Downloading ' + n + '/' + m + '…'));
    const safe = String(h.name || a.name || 'attachment').replace(/[^\w.\- ]+/g, '_');
    const uri = FS.cacheDirectory + Date.now() + '-' + safe;
    await FS.writeAsStringAsync(uri, b64, { encoding: 'base64' });
    return { uri, mime: h.mime || a.mime || '', name: safe };
  }, [enqueue]);

  const act = useMemo(() => ({
    markRead: (id, read) => enqueue({ t: 'mark', th: id, read }, { id, patch: { unread: !read } }),
    archive: (id) => defer({ t: 'archive', th: id }, 'Conversation archived', id),
    trash: (id) => defer({ t: 'trash', th: id }, 'Moved to Trash', id),
    archiveNow: (id) => enqueue({ t: 'archive', th: id }, { id, patch: { gone: 'archive', goneAt: Date.now() } }),
    trashNow: (id) => enqueue({ t: 'trash', th: id }, { id, patch: { gone: 'trash', goneAt: Date.now() } }),
    spam: (id) => enqueue({ t: 'spam', th: id }, { id, patch: { gone: 'archive', goneAt: Date.now() } }),
    star: (id, on) => enqueue({ t: 'star', th: id, on }, { id, patch: { star: on } }),
    send: (m) => { const { files = [], ...rest } = m; let id; if (files.length && !demo.isDemo()) { id = uid(); uploadSend(id, rest, files); } else id = enqueue({ t: 'send', ...rest }); setSends((c) => [...c, { id, to: m.to || m.bcc, subject: m.subject, body: m.body, status: 'sending', uploading: files.length > 0 && !demo.isDemo() }]); if (demo.isDemo()) setTimeout(() => setSends((c) => c.map((x) => (x.id === id ? { ...x, status: 'sent' } : x))), 3500); return id; },
    syncNow: () => enqueue({ t: 'refresh' }),
    diag: (msg) => { if (!demo.isDemo()) enqueue({ t: 'diag', msg: String(msg).slice(0, 160) }); }, // lets the server log what this phone is doing (troubleshooting)
    pushTest: () => enqueue({ t: 'pushtest' }),
  }), [enqueue, defer, uploadSend]);

  // ---- conversations: cache first, then iCloud; when the bridge has not written it yet, ask for it and wait
  const loadThread = useCallback(async (id, { signal } = {}) => {
    if (demo.isDemo()) { if (/[?&]slow/.test(location.search)) await new Promise((r) => setTimeout(r, 20000)); return demo.thread(id); } // ?slow: preview of the loading screen
    const cached = threads.current[id] || await jget(K.th + id, null);
    if (cached) threads.current[id] = cached;
    const want = (list.find((x) => x.id === id) || {}).h;
    if (cached && (cached.rev || 0) >= DETAIL_REV && (!want || cached.h === want)) return cached;
    let asked = false, best = cached;
    if (!cached || (cached.rev || 0) < DETAIL_REV) { asked = true; enqueue({ t: 'open', th: id }); } // ask at once, then watch for the answer
    for (let i = 0; i < 60; i++) {
      if (signal && signal.aborted) return best;
      try {
        const t = await readThread(R.current.cfg, id);
        if (t && (t.rev || 0) >= DETAIL_REV) { best = t; if (!want || t.h === want) { stash(id, t); return t; } }
        else if (t && !best) best = t; // an old-format copy: show it only if the server never refreshes it
      } catch (e) { if (best) return best; }
      if (i === 0 && best && best !== cached) { /* stale copy is on screen already */ }
      if (!asked) { asked = true; enqueue({ t: 'open', th: id }); }
      if (best && i >= 14) { stash(id, best); return best; }
      await new Promise((r) => setTimeout(r, 900));
    }
    return best;
  }, [list, enqueue]);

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

  // ---- derived view of the list (optimistic overrides applied)
  const visible = useMemo(() => [...localSent.filter((l) => Date.now() - l.date < 120000 && !list.some((t) => (t.flags || []).includes('sent') && t.subject === l.subject && t.date >= l.date - 180000)), ...list].map((t) => {
    const o = over[t.id]; if (!o) return t;
    const flags = o.star === undefined ? t.flags : (o.star ? [...new Set([...(t.flags || []), 'star'])] : (t.flags || []).filter((f) => f !== 'star'));
    const fl = o.gone === 'archive' ? flags.filter((f) => f !== 'inbox') : flags;
    return { ...t, unread: o.unread === undefined ? t.unread : o.unread, flags: fl, trashed: o.gone === 'trash' };
  }).filter((t) => !t.trashed), [list, over, localSent]);

  const online = demo.isDemo() || !!(status && ago(status.ts) < 150000);
  const value = { contacts, suggestRemote, sends, clearSend: (id) => setSends((c) => c.filter((s) => s.id !== id)), cfg: cfg || (demo.isDemo() ? { demo: 1 } : null), list: visible, status, net, online, pending, failed, dismissFailed: (id) => setFailed((c) => c.filter((f) => f.op.id !== id)),
    retryFailed: (f) => { setFailed((c) => c.filter((x) => x.op.id !== f.op.id)); { const { id, ts, ...rest } = f.op; enqueue(rest); }; },
    undo, undoLast, openAttachment,
    refresh, act, loadThread, search, bump: () => bump((x) => x + 1) };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
