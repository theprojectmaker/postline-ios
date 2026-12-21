// Postline PC bridge: Gmail <-> CloudKit. Runs on the open home network.
//   Gmail -> CloudKit: thread list + conversations are written to the public DB (records pl-state, pl-list-N, pl-t-<id>)
//   CloudKit -> Gmail: the app's requests in record pl-inbox (send, reply, read, archive, trash, star, open, search) are executed
// Usage: node bridge/bridge.mjs [--once]      (--once: one sync + one request pass, then exit)
import fs from 'node:fs';
import os from 'node:os';
import crypto from 'node:crypto';
import path from 'node:path';
import { loadConfig, STATE_FILE, here } from './config.mjs';
import { makeCk, PART } from './ck.mjs';
import { makeLease, joinParts } from './lease.mjs';
import { makePictures } from './pictures.mjs';

const cfg = loadConfig();
const ONCE = process.argv.includes('--once');
const log = (...a) => { const l = `${new Date().toISOString()} ${a.join(' ')}`; console.log(l); try { fs.appendFileSync(path.join(here, 'bridge.log'), l + '\n'); } catch { /* ignore */ } };
if (!fs.existsSync(cfg.ck.pemPath)) { console.error('CloudKit key not found at ' + cfg.ck.pemPath + ' (set ck.pemPath in bridge/config.json)'); process.exit(1); }

// single instance: a second copy would fight over the same Chrome profile
import('node:net').then(({ default: net }) => net.createServer().on('error', () => { console.error('Another Postline bridge is already running.'); process.exit(3); }).listen(Number(process.env.PL_LOCK_PORT) || 8793, '127.0.0.1')).catch(() => {});
const ck = makeCk(cfg.ck);
const pics = makePictures({ dir: here, ck, log });
const DREV = 3; // format of the saved conversations (3 = formatted text + pictures)
const verKey = (x) => DREV + '|' + ((x && (x.c || x.h)) || '1');
const wrote = (id, s) => { S.written[id] = verKey(s); delete S.fails[id]; if (S.sums[id]) S.sums[id].dr = DREV; };
let mail, account = '';
const SIM = !!process.env.PL_SIMULATE_SIGNOUT; // test switch: behaves as if Gmail had signed us out
async function needSignIn() {
  log('Google refused the saved login - alerting the user, then stopping (a new sign-in is needed)');
  try {
    await adoptTokensForAlert();
    await sendPush([{ title: SIM ? 'Postline sign-in alert (test only)' : 'Postline needs a sign-in', body: SIM ? 'This is a test of the alert. Nothing is wrong.' : 'The server lost its Gmail login, so mail is paused. Open Postline for what to do.', data: { kind: 'signin' } }]);
  } catch (e) { log('alert push failed', String(e.message).slice(0, 100)); }
  try { await publishState({ needsSignIn: true, online: false }); } catch { /* ignore */ }
  process.exit(2);
}
async function adoptTokensForAlert() { // the push tokens may not be loaded yet when the login fails right at start
  if (Object.keys(S.push).length) return;
  const [pu] = await ck.lookup(['pl-push']); const p = ck.jsonOf(pu) || {};
  for (const t of p.tokens || []) S.push[t] = { at: Date.now() };
}
async function startBackend() {
  if (SIM) { throw Object.assign(new Error('simulated sign-out'), { fatal: true }); }
  if (cfg.backend === 'api') mail = await (await import('./api-backend.mjs')).makeApiBackend(cfg);
  else mail = await (await import('./web-backend.mjs')).makeWebBackend(cfg, log);
  account = (mail.account || '').toLowerCase();
}

// ---- people directory: addresses seen in mail + the school directory crawled through Gmail's suggestions
const addrRe = /"?([^",<>;]*?)"?\s*<([^<>\s]+@[^<>\s]+)>|([\w.+-]+@[\w-]+(?:\.[\w-]+)+)/g;
function harvest(text) {
  let n = 0; if (!text) return n;
  for (const m of String(text).matchAll(addrRe)) {
    const email = (m[2] || m[3] || '').toLowerCase().replace(/[.,;]+$/, ''); if (!email || /noreply|no-reply|donotreply|mailer-daemon/.test(email)) continue;
    const name = (m[1] || '').trim(); let c = S.contacts[email]; if (!c) { c = S.contacts[email] = { n: '', c: 0 }; S.cdirty = 1; }
    if (name && name.toLowerCase() !== email && name !== c.n && (!c.n || name.length > c.n.length)) { c.n = name; S.cdirty = 1; } // only a new person or name is worth sending the whole directory again
    c.c++; n++;
  }
  return n;
}
const S = (() => { try { return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); } catch { return {}; } })();
S.push ||= {}; S.notified ||= {}; S.pushSince ||= Date.now();
S.contacts ||= {}; S.crawl ||= { q: 'abcdefghijklmnopqrstuvwxyz'.split(''), done: 0 }; S.cver ||= 0; S.cparts ||= 0;
S.threads ||= {}; S.fails ||= {}; S.sums ||= {}; S.done ||= {}; S.ver ||= 0; S.parts ||= 0; S.written ||= {};
const save = () => fs.writeFileSync(STATE_FILE, JSON.stringify(S));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function pool(items, n, fn) {
  const out = new Array(items.length); let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); } }));
  return out;
}

async function detailRecord(id, live = false) {
  const { summary, detail, pics: seen, images } = await mail.fetchThread(id, { live });
  detail.msgs.forEach((m) => harvest([m.from, m.to, m.cc].filter(Boolean).join(', ')));
  pics.note(seen);
  const ver = Date.now();
  if (images && Object.keys(images).length) { detail.img = ver; await ck.save([{ name: `pl-i-${id}`, json: ck.pack(images), ver }]); }
  let json = ck.pack(detail);
  for (const m of detail.msgs) { if (json.length < 600000) break; if (m.html) { m.html = ''; json = ck.pack(detail); } } // too big for one record: the oldest messages lose their formatting first
  for (const max of [15000, 4000, 500]) { if (json.length < 900000) break; detail.msgs.forEach((m) => { m.text = (m.text || '').slice(0, max); }); json = ck.pack(detail); }
  return { summary, item: { name: `pl-t-${id}`, json, ver } };
}

for (const t of Object.values(S.sums)) if (t.n >= 100) { t.n = 1; S.ver = 0; } // counts once read from digits in the subject line; ver 0 = publish the list again
const START = Date.now();
let lastTickDone = Date.now();
let publishing = false, pendingForce = false, lastPublish = 0, info = { unread: 0 };
function stateItem(extra = {}) {
  const handled = Object.fromEntries(Object.entries(S.done).sort((a, b) => b[1].ts - a[1].ts).slice(0, 100).map(([k, v]) => [k, { ok: v.ok, err: v.err, ts: v.ts, ...(v.res || {}) }]));
  const body = { ts: Date.now(), online: true, src: cfg.role, where: cfg.where, host: os.hostname(), since: START, push: Object.keys(S.push).length, account, ver: S.ver, parts: S.parts, cver: S.cver, cparts: S.cparts, av: pics.versions(), ccount: Object.keys(S.contacts).length, crawlLeft: S.crawl.q.length, unread: info.unread, handled, ...extra };
  return { name: 'pl-state', json: ck.pack(body), ver: Date.now() };
}
async function publishState(extra = {}) {
  await ck.save([stateItem(extra)]);
  lastPublish = Date.now();
}

/** Gmail -> CloudKit. Fetches only threads whose historyId changed. */
async function sync(wanted = []) {
  const T0 = Date.now();
  const ids = await mail.listIds();
  const tList = Date.now() - T0;
  const removed = Object.keys(S.sums).filter((id) => !ids.has(id));
  const writes = [];
  let fetchedNow = 0;
  let touched = removed.length > 0, lines = 0;
  for (const id of ids.keys()) { // the list lines first: new, read, starred, archived
    const s = mail.summaryOf && mail.summaryOf(id), prev = S.sums[id];
    if (s && (!prev || prev.h !== s.h || String(prev.flags) !== String(s.flags) || prev.who !== s.who)) { S.sums[id] = { ...(prev || {}), ...s, n: s.n }; harvest(s.from); touched = true; lines++; }
  }
  for (const id of removed) { delete S.sums[id]; delete S.threads[id]; delete S.written[id]; }
  if (touched) await publishListNow();
  // then the conversation texts, so the app has them before they are opened: asked-for first, then a few out-of-date ones per round
  const verOf = (id) => verKey(S.sums[id]);
  const stale = [...ids.keys()].slice(0, Math.max(cfg.prewarm, 20)).filter((id) => !wanted.includes(id) && S.sums[id] && S.written[id] !== verOf(id) && !(S.fails[id] && S.fails[id].v === verOf(id) && S.fails[id].n >= 3));
  const changed = [...wanted, ...stale.slice(0, 4)].map((id) => [id]);
  await pool(changed, 1, async ([id]) => {
    fetchedNow++;
    let r;
    try { r = await detailRecord(id); }
    catch (e) {
      if (/browser has been closed|context or browser|Target page, context/i.test(e.message)) throw e;
      log('skipping one conversation:', String(e.message).split('\n')[0].slice(0, 90));
      S.fails[id] = { v: verOf(id), n: S.fails[id] && S.fails[id].v === verOf(id) ? S.fails[id].n + 1 : 1 };
      return;
    }
    const { summary, item } = r;
    harvest(summary.from);
    if (S.sums[id] && S.sums[id].dr !== DREV) touched = true;
    writes.push(item); wrote(id, summary);
    if (S.sums[id] && S.sums[id].n !== summary.n) { S.sums[id].n = summary.n; touched = true; }
  });
  if (writes.length) await ck.save(writes);
  info.unread = await mail.unread();
  if (touched || !S.ver) { await publishListNow(); await notifyNew(); }
  save();
  if (lines || removed.length || writes.length) log(`sync: ${lines} lines, ${removed.length} removed, ${writes.length} conversations written (lists ${Math.round(tList / 1000)}s, total ${Math.round((Date.now() - T0) / 1000)}s)`);
  return changed.length;
}

// ---- notifications: Expo's push service (reachable from this PC) -> Apple's push service -> the iPad (works on an Apple-only Wi-Fi)
const EXPO_PROJECT = '21d149c3-60cd-45cc-8ee1-1275ff65ff35', APP_ID = 'com.solyapps.postline';
const expoPost = (url, body) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(20000) });
async function sendPush(msgs) {
  const tokens = Object.keys(S.push);
  if (!msgs.length || !tokens.length) return;
  const res = await expoPost('https://exp.host/--/api/v2/push/send', msgs.flatMap((m) => tokens.map((to) => ({ to, sound: 'default', priority: 'high', _contentAvailable: true, ...m }))));
  const j = await res.json().catch(() => ({}));
  (j.data || []).forEach((t, i) => { if (t && t.status === 'error' && /DeviceNotRegistered/.test((t.details || {}).error || '')) delete S.push[tokens[i % tokens.length]]; });
  log(`push: sent ${msgs.length} to ${tokens.length} device(s) -> ${res.status}`);
  (j.data || []).forEach((t) => { if (t && t.status === 'error') log('push ticket error:', String(t.message || '').slice(0, 160), '|', JSON.stringify(t.details || {}).slice(0, 120)); else if (t) log('push ticket ok'); });
}
const nameOf = (s = '') => { const m = String(s).match(/^\s*"?([^"<]*?)"?\s*</); return (m && m[1].trim()) || String(s).split('@')[0] || 'New mail'; };
async function notifyNew() {
  if (!Object.keys(S.push).length) return;
  const out = [];
  for (const t of Object.values(S.sums)) {
    if (!t.unread || !(t.flags || []).includes('inbox') || t.date <= S.pushSince) continue;
    const key = t.id + ':' + t.date; if (S.notified[key]) continue;
    S.notified[key] = Date.now();
    if (account && String(t.from || '').toLowerCase().includes(account)) continue; // my own message
    out.push({ title: nameOf(t.from), subtitle: t.subject || '(no subject)', body: (t.snippet || t.subject || '(no subject)').slice(0, 140), badge: info.unread || 1, categoryId: 'mail', data: { kind: 'mail', id: t.id } });
  }
  const keys = Object.keys(S.notified); if (keys.length > 400) keys.sort((a, b) => S.notified[a] - S.notified[b]).slice(0, keys.length - 300).forEach((k) => delete S.notified[k]);
  if (out.length) await sendPush(out.slice(0, 6)).catch((e) => log('push failed', e.message));
}

// ---- attachments: files cross iCloud as sealed chunks (pl-b-<key>-<i>); the PC/server writes the ones the app asked for and
// reads the ones the app uploaded. Chunks are deleted again after a few hours.
const BLOB_CHUNK = 400000;
const blobsMade = (S.blobs ||= []);
async function writeBlob(key, buf) {
  const b64 = buf.toString('base64'), parts = Math.max(1, Math.ceil(b64.length / BLOB_CHUNK)), ver = Date.now();
  for (let i = 0; i < parts; i += 4) await ck.save(Array.from({ length: Math.min(4, parts - i) }, (_, k) => ({ name: `pl-b-${key}-${i + k}`, json: ck.pack({ d: b64.slice((i + k) * BLOB_CHUNK, (i + k + 1) * BLOB_CHUNK) }), ver })));
  blobsMade.push({ key, parts, ts: Date.now() }); save();
  return parts;
}
async function readBlob(key, parts) {
  const out = [];
  for (let i = 0; i < parts; i += 4) {
    const names = Array.from({ length: Math.min(4, parts - i) }, (_, k) => `pl-b-${key}-${i + k}`);
    const recs = await ck.lookup(names);
    for (const n of names) { const o = ck.jsonOf(recs.find((r) => r.recordName === n)); if (!o || typeof o.d !== 'string') throw new Error('Attachment data is not in iCloud'); out.push(o.d); }
  }
  return Buffer.from(out.join(''), 'base64');
}
async function purgeBlobs() {
  const old = blobsMade.filter((b) => Date.now() - b.ts > 6 * 3600000);
  if (!old.length) return;
  for (const b of old) {
    try { for (let i = 0; i < b.parts; i += 10) await ck.call('records/modify', { operations: Array.from({ length: Math.min(10, b.parts - i) }, (_, k) => ({ operationType: 'forceDelete', record: { recordName: `pl-b-${b.key}-${i + k}` } })) }); } catch { /* try again later */ }
  }
  S.blobs = blobsMade.filter((b) => Date.now() - b.ts <= 6 * 3600000); blobsMade.length = 0; blobsMade.push(...S.blobs); save();
}
if (!ONCE) setInterval(() => { purgeBlobs().catch(() => {}); }, 30 * 60000);
const safeName = (n) => String(n || 'file').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').slice(0, 120) || 'file';
async function stageFiles(op) { // the app's uploaded attachments -> temp files Gmail can attach
  const dir = path.join(os.tmpdir(), 'platt-' + crypto.randomBytes(5).toString('hex')); fs.mkdirSync(dir, { recursive: true });
  const files = [];
  for (const a of op.att.slice(0, 6)) {
    const buf = await readBlob(a.key, a.parts);
    const p = path.join(dir, safeName(a.name)); fs.writeFileSync(p, buf);
    files.push({ path: p, name: safeName(a.name), size: buf.length });
  }
  return { dir, files };
}

async function execute(op) {
  switch (op.t) {
    case 'pushreg': { // the iPad cannot reach Expo itself on the school Wi-Fi: make the registration here on its behalf
      const b = (op.body && typeof op.body === 'object') ? op.body : {};
      const reg = { type: 'apns', deviceId: String(b.deviceId || '').toLowerCase().slice(0, 80), development: !!b.development, appId: APP_ID, deviceToken: String(b.deviceToken || ''), projectId: EXPO_PROJECT };
      if (!/^[0-9a-f]{32,200}$/i.test(reg.deviceToken) || !/^[\w-]{8,80}$/.test(reg.deviceId)) return { res: { dropped: 1 } };
      const res = await expoPost('https://exp.host/--/api/v2/push/getExpoPushToken', reg);
      const j = await res.json().catch(() => ({}));
      const tok = String(((j || {}).data || {}).expoPushToken || '');
      if (!/^ExponentPushToken\[[\w-]+\]$/.test(tok)) throw new Error('Expo refused the registration (' + res.status + ')');
      S.push[tok] = { at: Date.now() }; S.pushSince = Date.now();
      await sendPush([{ title: 'Postline', body: 'Notifications are on. New mail will pop up here.', data: { kind: 'test' } }]);
      return { res: { registered: 1 } };
    }
    case 'push': { // a device that could reach Expo itself sent its token
      const tok = String(op.token || '');
      if (!/^ExponentPushToken\[[\w-]+\]$/.test(tok)) return { res: { dropped: 1 } };
      if (!S.push[tok]) { S.push[tok] = { at: Date.now() }; S.pushSince = Date.now(); await sendPush([{ title: 'Postline', body: 'Notifications are on. New mail will pop up here.', data: { kind: 'test' } }]); }
      return { res: { registered: 1 } };
    }
    case 'diag': log('APP DIAG:', String(op.msg || '').slice(0, 160)); return {};
    case 'pushtest': await sendPush([{ title: 'Postline', body: 'Notifications are working ✓', data: { kind: 'test' } }]); return { res: { sent: Object.keys(S.push).length } };
    case 'suggest': {
      if (!mail.suggest) throw new Error('This backend has no directory search');
      const rows = await mail.suggest(String(op.q || '').slice(0, 40));
      pics.note(rows);
      rows.forEach((r) => { const c = S.contacts[r.e.toLowerCase()] || (S.cdirty = 1, S.contacts[r.e.toLowerCase()] = { n: '', c: 0 }); if (r.n && !c.n) { c.n = r.n; S.cdirty = 1; } c.c++; });
      await ck.save([{ name: `pl-g-${op.id}`, json: ck.pack(rows.map((r) => ({ e: r.e.toLowerCase(), n: r.n }))), ver: Date.now() }]);
      return { res: { n: rows.length } };
    }
    case 'send': {
      if (!String(op.to || '').trim() && !String(op.bcc || '').trim()) throw new Error('No recipient');
      if (!(op.att && op.att.length)) return { res: await mail.send(op), mail: true };
      const staged = await stageFiles(op);
      try { return { res: await mail.send(Object.assign(op, { files: staged.files })), mail: true }; }
      finally { try { fs.rmSync(staged.dir, { recursive: true, force: true }); } catch { /* ignore */ } }
    }
    case 'att': { // the app wants to open an attachment: download it from Gmail and hand it over in chunks
      if (!mail.download) throw new Error('This backend cannot download attachments');
      const url = String(op.url || '');
      if (!/^https:\/\/mail\.google\.com\/mail\//.test(url)) throw new Error('Not a Gmail attachment link');
      const buf = await mail.download(url);
      if (buf.length > 12 * 1024 * 1024) throw new Error('Attachment is larger than 12 MB');
      const parts = await writeBlob(op.id, buf);
      return { res: { parts, size: buf.length, name: safeName(op.name), mime: String(op.mime || '').slice(0, 80) } };
    }
    case 'spam': if (!mail.spam) throw new Error('Not supported'); await mail.spam(op.th); return { mail: true };
    case 'mark': await mail.mark(op.th, !!op.read); return { mail: true };
    case 'archive': await mail.archive(op.th); return { mail: true };
    case 'trash': await mail.trash(op.th); return { mail: true };
    case 'star': await mail.star(op.th, !!op.on); return { mail: true };
    case 'open': { // fetch just this conversation now (the full mailbox read comes later), so it opens in a couple of seconds
      try { const r = await detailRecord(op.th, true); await ck.save([r.item]); wrote(op.th, r.summary); harvest(r.summary.from); return { res: { opened: 1 } }; }
      catch (e) { if (/browser has been closed|context or browser|Target page, context/i.test(e.message)) throw e; return { want: [op.th] }; } // fall back to the full sync
    }
    case 'refresh': return { mail: true };
    case 'cancel': return { res: { late: S.done[op.ref] && S.done[op.ref].ok ? 1 : 0 } }; // the cancelling itself happens in processOps, before anything runs
    case 'search': {
      const sums = (await mail.search(String(op.q || ''))).sort((a, b) => b.date - a.date);
      await ck.save([{ name: `pl-s-${op.id}`, json: ck.pack(sums), ver: Date.now() }]);
      return { res: { n: sums.length } };
    }
    default: throw new Error('Unknown request ' + op.t);
  }
}

/** CloudKit -> Gmail. Each request id runs once, even across restarts. */
const UNDO_MS = 3500;         // how long "Undo" works; the message is typed into Gmail meanwhile, so it costs almost no time
const sentKeys = new Map();   // what was sent lately, to catch the same message arriving twice
const running = new Set();    // sends being worked on right now
let sendQ = Promise.resolve();
const inboxOps = async () => { const [rec] = await ck.lookup(['pl-inbox']); return ((ck.jsonOf(rec) || {}).ops || []).filter((o) => o && o.id); };
const undone = { ok: false, err: 'Undone', res: { cancelled: 1 } };

async function runSend(op, seen) {
  S.inflight[op.id] = Date.now(); save();
  const gate = op.dry ? async () => true : !op.undo ? null : async () => { // true = Undo was tapped
    for (;;) {
      const last = Date.now() - seen >= UNDO_MS;
      const ops = await inboxOps().catch(() => null);
      if (ops && ops.some((o) => o.t === 'cancel' && o.ref === op.id)) return true;
      if (last) return false;
      await sleep(Math.min(400, Math.max(50, UNDO_MS - (Date.now() - seen))));
    }
  };
  let out;
  for (let n = 1; ; n++) {
    const job = { ...op, gate };
    try { const r = await execute(job); out = r.res && r.res.cancelled ? { ...undone } : { ok: true, res: r.res }; log(out.ok ? 'op ok' : 'op cancelled', 'send', op.id, 'in ' + (Date.now() - seen) + ' ms;', (job.steps || []).join(', ')); break; }
    catch (e) {
      job.dead = true; // whatever is still going on in that tab may no longer press Send
      const m = String(e.message).split('\n')[0];
      log('send steps', op.id, (job.steps || []).join(', ') || 'none', job.pressed ? '| Send pressed' : '| Send not pressed');
      if (!job.pressed && !/refused|No recipient/.test(m) && n < 3) { log('op will retry send', op.id, '(' + n + ')', m.slice(0, 80)); await sleep(1000); continue; } // nothing went out yet: safe to do again
      if (/browser has been closed|context or browser|Target page, context|Timeout|Navigation|net::|crash/i.test(e.message) && !/did not confirm/.test(m) && n < 4) { log('op will retry send', op.id, '(' + n + ')', m.slice(0, 80)); await sleep(1500); continue; }
      // after Send was pressed without an answer, trying again could send it twice: say so instead
      out = { ok: false, err: /did not confirm/.test(m) ? 'Gmail did not confirm this message. Check Sent before sending it again.' : m.slice(0, 160) }; log('op FAILED send', op.id, m); break;
    }
  }
  delete S.inflight[op.id]; running.delete(op.id); S.done[op.id] = { ...out, ts: Date.now() }; save();
  await publishState().catch(() => {});
  if (out.ok) { syncNeeded = true; refreshSent(); }
}

/** CloudKit -> Gmail. Each request id runs once, even across restarts. */
async function processOps() {
  const ops = (await inboxOps()).filter((o) => !S.done[o.id] && !running.has(o.id)).sort((a, b) => (a.ts || 0) - (b.ts || 0));
  if (!ops.length) return { mail: false, want: [] };
  let mail = false; const want = [];
  S.inflight ||= {};
  const stopped = new Set(ops.filter((o) => o.t === 'cancel').map((o) => o.ref));
  for (const op of ops.filter((o) => o.t === 'send')) { // sends first, beside everything else
    if (S.inflight[op.id]) { // it had started when the bridge was stopped: it may or may not have gone out, so do not risk a duplicate
      delete S.inflight[op.id]; S.done[op.id] = { ok: false, err: 'The server restarted while this was sending. Check your Sent folder before sending it again.', ts: Date.now() }; save();
      log('op INTERRUPTED (not repeated)', op.t, op.id); await publishState().catch(() => {}); continue;
    }
    if (stopped.has(op.id)) { S.done[op.id] = { ...undone, ts: Date.now() }; save(); log('op cancelled', op.t, op.id); await publishState().catch(() => {}); continue; }
    const key = crypto.createHash('sha256').update(JSON.stringify([op.to, op.cc, op.bcc, op.threadId, op.subject, op.body, (op.att || []).map((a) => a.name + a.size)])).digest('hex');
    const twin = sentKeys.get(key);
    if (twin && Math.abs((op.ts || 0) - twin.ts) < 60000 && !stopped.has(twin.id) && (running.has(twin.id) || (S.done[twin.id] || {}).ok)) { // the same message tapped twice: the first one is the one that goes out
      S.done[op.id] = { ok: true, res: { twin: twin.id }, ts: Date.now() }; save(); log('op twin (not sent again)', op.t, op.id); continue;
    }
    sentKeys.set(key, { id: op.id, ts: op.ts || Date.now() });
    running.add(op.id); const seen = Date.now();
    sendQ = sendQ.then(() => runSend(op, seen)).catch((e) => { running.delete(op.id); log('send', String(e.message).slice(0, 100)); });
  }
  for (const op of ops.filter((o) => o.t !== 'send')) {
    let rec2;
    try { const r = await execute(op); rec2 = { ok: true, ts: Date.now(), res: r.res }; if (r.mail) mail = true; if (r.want) want.push(...r.want); log('op ok', op.t, op.id); }
    catch (e) {
      const transient = /browser has been closed|context or browser|Target page, context|Timeout|in time|Navigation|net::|crash/i.test(e.message);
      S.tries = S.tries || {}; S.tries[op.id] = (S.tries[op.id] || 0) + 1;
      if (transient && S.tries[op.id] < 4) { log('op will retry', op.t, op.id, '(' + S.tries[op.id] + ')', String(e.message).split('\n')[0].slice(0, 80)); save(); await sleep(1500); continue; }
      rec2 = { ok: false, err: String(e.message).split('\n')[0].slice(0, 160), ts: Date.now() }; log('op FAILED', op.t, op.id, String(e.message).split('\n')[0]);
    }
    S.done[op.id] = rec2; save();
    await publishState().catch(() => {}); // the app's spinner ends as soon as THIS request is done
  }
  const cutoff = Date.now() - 3 * 86400000;
  for (const k of Object.keys(S.done)) if (S.done[k].ts < cutoff) delete S.done[k];
  save();
  return { mail, want };
}

// Writes the contact list when it changed (parts like the mailbox list). Sorted so frequent contacts come first.
async function publishContacts() {
  if (!S.cdirty) return; S.cdirty = 0;
  const list = Object.entries(S.contacts).map(([e, v]) => ({ e, n: v.n || '', c: v.c })).sort((a, b) => b.c - a.c);
  const json = ck.pack(list), ver = Date.now(), parts = Math.max(1, Math.ceil(json.length / PART));
  await ck.save(Array.from({ length: parts }, (_, i) => ({ name: `pl-contacts-${i}`, json: json.slice(i * PART, (i + 1) * PART), ver })));
  S.cver = ver; S.cparts = parts; save(); await publishState();
  log(`contacts: ${list.length} published`);
}

// Background crawl of the school directory: every 2-letter-and-longer prefix that fills Gmail's suggestion list is split further.
async function crawlLoop() {
  if (!mail.suggest) return;
  let lastPub = 0, finished = false;
  const worker = async () => {
    for (;;) {
      await sleep(250);
      if (publishing) { await sleep(1500); continue; } // mail work always goes first
      if (fs.existsSync(path.join(here, 'PAUSE'))) { await sleep(5000); continue; }
      const q = S.crawl.q.shift();
      if (!q) {
        if (!finished && S.crawl.done) { finished = true; log(`directory crawl finished: ${Object.keys(S.contacts).length} people`); }
        await sleep(30000); if (S.cdirty && Date.now() - lastPub > 60000) { lastPub = Date.now(); await publishContacts().catch(() => {}); }
        continue;
      }
      finished = false;
      try {
        const rows = await mail.suggest(q);
        for (const r of rows) { const e = r.e.toLowerCase(); const c = S.contacts[e] || (S.contacts[e] = { n: '', c: 0 }); if (r.n) c.n = r.n; S.cdirty = 1; }
        // a full suggestion list means more people share this prefix: split it by the next letter (down to 5 letters)
        if (rows.length >= 8 && q.length < 5) for (const ch of 'abcdefghijklmnopqrstuvwxyz') S.crawl.q.push(q + ch);
        S.crawl.done++;
        if (S.crawl.done % 25 === 0) save();
        if (S.cdirty && Date.now() - lastPub > 60000) { lastPub = Date.now(); await publishContacts(); }
      } catch (e) { S.crawl.q.unshift(q); log('crawl error', e.message); if (/browser has been closed|context or browser|Target page, context/i.test(e.message)) process.exit(4); await sleep(20000); }
    }
  };
  await Promise.all([worker(), worker(), worker()]);
}

// ---- live inbox: notice new mail within seconds, publish the list line at once and push-notify (full conversations follow on the next sync)
let listChain = Promise.resolve();
async function publishListNow() {
  const run = listChain.then(async () => {
    const list = Object.values(S.sums).sort((a, b) => b.date - a.date);
    const json = ck.pack(list), ver = Date.now(), parts = Math.max(1, Math.ceil(json.length / PART));
    const old = [S.ver, S.parts]; S.ver = ver; S.parts = parts;
    try { await ck.save([...Array.from({ length: parts }, (_, i) => ({ name: `pl-list-${i}`, json: json.slice(i * PART, (i + 1) * PART), ver })), stateItem()]); }
    catch (e) { [S.ver, S.parts] = old; throw e; }
    lastPublish = Date.now(); save();
  });
  listChain = run.catch(() => {});
  return run;
}
// the full text of a just-arrived conversation is written right after its list line, so opening it does not wait for the next sync
let prefetching = false;
const toFetch = [];
async function prefetch(ids) {
  for (const id of ids) if (!toFetch.includes(id)) toFetch.push(id);
  if (prefetching) return;
  prefetching = true;
  while (toFetch.length) {
    const id = toFetch.shift();
    try {
      const t0 = Date.now(); const r = await detailRecord(id, true);
      await ck.save([r.item]);
      wrote(id, r.summary); harvest(r.summary.from);
      log(`live: conversation ${id.slice(-6)} ready in ${Date.now() - t0} ms`);
      const line = S.sums[id]; // a silent push: iOS starts the app in the background (even when it was closed) and the message is saved on the phone
      if (line && line.unread && (line.flags || []).includes('inbox') && Date.now() - line.date < 600000) sendPush([{ sound: undefined, priority: 'normal', data: { kind: 'sync', id } }]).catch(() => {});
    } catch (e) { log('prefetch', String(e.message).split('\n')[0].slice(0, 90)); }
  }
  save();
  prefetching = false;
}
async function watchLoop() {
  if (!mail.watch) return;
  let last = null;
  for (;;) {
    await sleep(300);
    if (fs.existsSync(path.join(here, 'PAUSE'))) { await sleep(5000); continue; }
    try {
      const rows = await mail.watch();
      if (!rows.length) continue;
      const sig = rows.map((r) => r.id + ':' + r.h).join('|');
      if (last !== null && sig !== last) {
        let changed = 0; const fresh = [];
        for (const r of rows) {
          const prev = S.sums[r.id];
          if (prev && prev.h === r.h) continue;
          if (!prev || prev.c !== r.c) fresh.push(r.id);
          S.sums[r.id] = { ...(prev || {}), ...r, flags: [...new Set([...(r.flags || []), ...((prev && prev.flags) || [])])], n: Math.max(r.n || 1, (prev && prev.n) || 1) };
          harvest(r.from); changed++;
        }
        if (changed) { info.unread = rows.filter((r) => r.unread).length; notifyNew().catch((e) => log('push failed', e.message)); await publishListNow(); log(`live: ${changed} inbox change(s) published`); prefetch(fresh.slice(0, 3)); }
      }
      last = sig;
    } catch (e) {
      if (/browser has been closed|context or browser|Target page, context/i.test(e.message)) { log('Chrome is gone - exiting'); process.exit(4); }
      log('watch', String(e.message).split('\n')[0].slice(0, 100)); await sleep(8000);
    }
  }
}

// ---- profile pictures: download what Gmail pages showed; people without one yet are looked up through the recipient suggestions, slowly
async function picturesLoop() {
  if (!mail.image) return;
  if (account && mail.accountPic) pics.note([{ e: account, p: mail.accountPic }]);
  const emailOf = (s) => ((String(s || '').match(/[^<>\s]+@[^<>\s]+/) || [''])[0]).toLowerCase();
  for (;;) {
    await sleep(4000);
    if (fs.existsSync(path.join(here, 'PAUSE'))) continue;
    try {
      if (await pics.work(mail)) await publishState();
      if (publishing || !mail.suggest) continue;
      const em = [...Object.values(S.sums).map((t) => emailOf(t.from)), ...Object.entries(S.contacts).filter(([, v]) => v.c >= 3).sort((a, b) => b[1].c - a[1].c).slice(0, 250).map(([e]) => e)].find((e) => pics.missing(e) && !/no.?reply/.test(e));
      if (!em) continue;
      const hit = (await mail.suggest(em)).find((r) => r.e.toLowerCase() === em && r.p);
      if (hit) pics.note([hit]); else pics.none(em);
    } catch (e) { log('pictures loop', String(e.message).split('\n')[0].slice(0, 90)); await sleep(20000); }
  }
}

// ---- requests from the app are handled in their own loop, so a send never waits for a mailbox sync
let syncNeeded = false, wantQueue = [], opsBusy = false;
const mergeRows = (rows) => {
  let changed = 0;
  for (const r of rows) {
    const prev = S.sums[r.id];
    if (prev && (prev.flags || []).includes('inbox') && (r.flags || [])[0] === 'sent') { if (!prev.flags.includes('sent')) { prev.flags.push('sent'); changed++; } continue; } // the inbox line wins
    if (prev && prev.h === r.h && (r.flags || []).every((f) => (prev.flags || []).includes(f))) continue;
    S.sums[r.id] = { ...(prev || {}), ...r, flags: [...new Set([...(r.flags || []), ...((prev && prev.flags) || [])])], n: Math.max(r.n || 1, (prev && prev.n) || 1) };
    harvest(r.from); changed++;
  }
  return changed;
};
let sentRefreshing = false;
async function refreshSent() {
  if (sentRefreshing || !mail.quick) return;
  sentRefreshing = true;
  try {
    for (let a = 0; a < 4; a++) { // Gmail's Sent list updates a moment after the send: look again until the new message is in it
      const n = mergeRows(await mail.quick('sent'));
      if (n) { await publishListNow(); log('live: sent folder refreshed'); break; }
      await sleep(1500);
    }
  } catch (e) { log('sent refresh', String(e.message).split('\n')[0].slice(0, 90)); }
  finally { sentRefreshing = false; }
}
async function opsLoop() {
  for (;;) {
    await sleep(250);
    if (opsBusy || fs.existsSync(path.join(here, 'PAUSE'))) continue;
    opsBusy = true;
    try {
      const r = await processOps();
      if (r.mail) syncNeeded = true;
      if (r.want && r.want.length) wantQueue.push(...r.want);
    } catch (e) {
      log('ops loop', String(e.message).split('\n')[0].slice(0, 100));
      if (/browser has been closed|context or browser|Target page, context/i.test(e.message)) process.exit(4);
    } finally { opsBusy = false; lastTickDone = Date.now(); }
  }
}

let tickAt = 0;
async function tick(force) {
  if (fs.existsSync(path.join(here, 'PAUSE'))) return; // kill switch: create a file named PAUSE in bridge/
  if (publishing) { pendingForce ||= force; return; }
  publishing = true; tickAt = Date.now();
  try {
    const want = wantQueue.splice(0), mail = syncNeeded; syncNeeded = false;
    if (force || mail || want.length || Date.now() - (S.lastSync || 0) > 20000) { await sync(want); S.lastSync = Date.now(); save(); }
    if (Date.now() - lastPublish > 40000) await publishState(); // heartbeat so the app can tell the PC is alive
  } catch (e) {
    log('ERROR', e.message);
    if (/browser has been closed|context or browser|Target page, context|Browser closed|crashed/i.test(e.message)) { log('Chrome is gone - exiting so the watchdog restarts the bridge'); process.exit(4); }
    if (e.fatal) await needSignIn();
  } finally { publishing = false; lastTickDone = Date.now(); }
}

// ---- PC / cloud-standby handoff (see lease.mjs): the cloud copy sleeps until the PC has been silent for 90 s
async function adopt() { // pick up what the other copy learned: handled requests, push tokens, contacts
  try {
    const [st, pu] = await ck.lookup(['pl-state', 'pl-push']);
    const s = ck.jsonOf(st) || {}, p = ck.jsonOf(pu) || {};
    for (const [id, v] of Object.entries(s.handled || {})) if (!S.done[id]) S.done[id] = { ok: v.ok, err: v.err, ts: v.ts || Date.now() };
    for (const t of p.tokens || []) if (!S.push[t]) S.push[t] = { at: Date.now() };
    if (s.cparts) {
      const recs = await ck.lookup(Array.from({ length: s.cparts }, (_, i) => `pl-contacts-${i}`));
      for (const c of joinParts(ck, cfg.ck.dataKey, recs)) { const cur = S.contacts[c.e] || (S.contacts[c.e] = { n: '', c: 0 }); if (c.n && !cur.n) cur.n = c.n; cur.c = Math.max(cur.c, c.c); }
      S.cver = s.cver; S.cparts = s.cparts;
    }
    S.pushSince = Math.max(S.pushSince || 0, cfg.role === 'cloud' ? (s.ts || Date.now()) : Date.now()); // cloud: tell about mail that came while the PC was off; PC: the cloud already told
    save(); log(`adopted: ${Object.keys(S.done).length} handled, ${Object.keys(S.push).length} device(s), ${Object.keys(S.contacts).length} contacts`);
  } catch (e) { log('adopt failed', String(e.message).slice(0, 100)); }
}
let pushSaved = '';
async function savePushTokens() { const j = JSON.stringify(Object.keys(S.push).sort()); if (j === pushSaved) return; await ck.save([{ name: 'pl-push', json: ck.pack({ tokens: Object.keys(S.push) }), ver: Date.now() }]); pushSaved = j; }
if (!ONCE) {
  const lease = makeLease(ck, cfg.role, log);
  const tookOver = await lease.acquire();
  await adopt(); // always: a fresh machine must know which requests were already handled (never re-run an old send)
  lease.keep();
  setInterval(() => { savePushTokens().catch(() => {}); }, 20000);
}
try { await startBackend(); } catch (e) { if (e.fatal) await needSignIn(); throw e; }
// hang guard: if no work cycle has finished for 4 minutes the browser is stuck - say where, then exit so the loop starts a fresh one
if (!ONCE) setInterval(async () => {
  const idle = Date.now() - Math.max(lastTickDone, (mail._progress && mail._progress()) || 0); // no finished cycle AND no browser activity
  const stuckSync = publishing && Date.now() - tickAt > 4 * 60000; // the request loop going round does not mean the mailbox sync is
  if (idle <= 4 * 60000 && !stuckSync) return;
  if (running.size && idle <= 4 * 60000) return; // never in the middle of a send
  let where = ''; try { where = mail._where ? mail._where() : ''; } catch { /* ignore */ }
  log('stuck for 4 minutes (' + where + ') - restarting'); process.exit(4);
}, 20000);
if (!ONCE) setInterval(() => { publishState().catch((e) => log('heartbeat', e.message)); }, 30000); // alive signal independent of slow syncs
log(`Postline bridge (${mail.name}) starting for ${account} -> ${cfg.ck.container} (${cfg.ck.environment})`);
await tick(true);
if (!ONCE && cfg.crawl) crawlLoop(); // the directory crawl is heavy: off unless config.json says "crawl": true
if (!ONCE && mail.warm) mail.warm();
if (!ONCE) watchLoop();
if (!ONCE) picturesLoop();
if (!ONCE) opsLoop();
if (!ONCE) { for (;;) { await sleep(5000); await tick(pendingForce); pendingForce = false; } }
