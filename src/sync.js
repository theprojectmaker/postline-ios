// Saved mail on the device, and the part that works while the app is closed: iOS starts it when a mail notification arrives (and now and
// then by itself), it downloads the new conversation and its pictures, so the message is already there when the app is opened.
import { AppState, Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Notifications from 'expo-notifications';
import * as TaskManager from 'expo-task-manager';
import * as BackgroundTask from 'expo-background-task';
import { SEED } from './seed';
import { canUse, readAvatars, readImages, readList, readState, readThreads } from './cloudcore';

export const DETAIL_REV = 2; // saved conversations older than this may hold Gmail's "Scanning for viruses" placeholder instead of the attachment
export const KEEP = 300;     // conversations saved on the device
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const cfgFromSeed = () => { try { const s = SEED ? JSON.parse(SEED) : null; return s && s.container ? s : null; } catch { return null; } };
export const K = { contacts: 'pl.contacts', list: 'pl.list', ver: 'pl.ver', pend: 'pl.pending', failed: 'pl.failed', status: 'pl.status', th: 'pl.th.', ths: 'pl.thidx', im: 'pl.im.', av: 'pl.av.', avs: 'pl.avs', drafts: 'pl.drafts', prefs: 'pl.prefs' };
export const jget = async (k, d) => { try { const v = await AsyncStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } };
export const jset = (k, v) => AsyncStorage.setItem(k, JSON.stringify(v)).catch(() => {});
/** Is the saved copy still what the list line describes? (c = the message content; h also changes when it is only read/starred) */
export const isFresh = (d, sum) => !!d && (d.rev || 0) >= Math.max(DETAIL_REV, (sum && sum.dr) || 0) && (!sum || (sum.c && d.c ? d.c === sum.c : !sum.h || d.h === sum.h));

// ---- conversations: memory + device
export const threads = {};        // {id: detail}
let index = null, indexLoad = null;
const loadIndex = () => (indexLoad ||= jget(K.ths, []).then((ix) => { index = [...new Set([...(index || []), ...ix])]; return index; }));
export const getThread = async (id) => threads[id] || (threads[id] = await jget(K.th + id, null)) || null;
export async function putThread(id, d) {
  threads[id] = d;
  await loadIndex();
  const n = [id, ...index.filter((x) => x !== id)];
  n.slice(KEEP).forEach((x) => { delete threads[x]; delete images[x]; AsyncStorage.multiRemove([K.th + x, K.im + x]).catch(() => {}); });
  index = n.slice(0, KEEP);
  await Promise.all([AsyncStorage.setItem(K.th + id, JSON.stringify(d)).catch(() => {}), jset(K.ths, index)]);
}
export async function warmMemory(onEach) { // at start: everything recent goes into memory, so opening a conversation never waits
  const ix = (await loadIndex()).slice(0, 80);
  for (let i = 0; i < ix.length; i += 10) { await Promise.all(ix.slice(i, i + 10).map(getThread)); if (onEach) onEach(); }
}

// ---- pictures inside messages
const images = {};                // {id: {v, map: {address: data URI}}}
export async function getImages(cfg, id, d) { // saved copy, else iCloud
  if (!d || !d.img) return null;
  const have = images[id] || (images[id] = await jget(K.im + id, null));
  if (have && have.v === d.img) return have.map;
  const map = await readImages(cfg, id);
  if (map) { images[id] = { v: d.img, map }; jset(K.im + id, images[id]); }
  return map || (have && have.map) || null;
}

// ---- profile pictures {email: data URI}
export const people = {};
const uri = (b64) => 'data:image/' + (b64.startsWith('iVBOR') ? 'png' : b64.startsWith('R0lG') ? 'gif' : b64.startsWith('UklG') ? 'webp' : 'jpeg') + ';base64,' + b64;
const addPeople = (o) => { for (const [e, b] of Object.entries(o || {})) people[e] = uri(b); };
let avs = null;
export async function loadPeople() {
  if (avs) return;
  avs = await jget(K.avs, []);
  (await Promise.all(avs.map((v, i) => (v ? jget(K.av + i, null) : null)))).forEach((o, i) => { if (o) addPeople(o); else avs[i] = 0; });
}
/** Downloads the groups whose version changed; true when something is new. */
export async function syncPeople(cfg, vers) {
  await loadPeople();
  let any = false;
  for (let i = 0; i < (vers || []).length; i++) {
    if (!vers[i] || avs[i] === vers[i]) continue;
    const o = await readAvatars(cfg, i); if (!o) continue;
    addPeople(o); await jset(K.av + i, o); avs[i] = vers[i]; await jset(K.avs, avs); any = true;
  }
  return any;
}

/** Saves the conversations of `list` that are missing or out of date. `first` = ids to take before all others. */
export async function fill(cfg, list, { max = 80, first = [], until = Infinity, pictures = 12, onSaved } = {}) {
  const order = [...list.filter((t) => first.includes(t.id)), ...list.filter((t) => !first.includes(t.id))].slice(0, max);
  const need = [];
  for (const t of order) if (!isFresh(await getThread(t.id), t)) need.push(t.id);
  let saved = 0;
  for (let i = 0; i < need.length && i < 36 && Date.now() < until; i += 6) {
    for (const d of await readThreads(cfg, need.slice(i, i + 6))) {
      const old = threads[d.id];
      if ((d.rev || 0) >= DETAIL_REV && (!old || old.h !== d.h || old.c !== d.c || (old.rev || 0) < d.rev || (old.msgs || []).length !== (d.msgs || []).length)) { await putThread(d.id, d); saved++; if (onSaved) onSaved(d); }
    }
  }
  for (const t of order.slice(0, pictures)) { if (Date.now() > until) break; const d = threads[t.id]; if (d && d.img) await getImages(cfg, t.id, d).catch(() => {}); }
  return saved;
}

// ---- in the background
export const live = { sync: null }; // set by the mail store while the app's screen code is running
let working = null;
async function standalone(want, until) {
  const cfg = cfgFromSeed(); if (!canUse(cfg)) return false;
  const st = await readState(cfg); if (!st) return false;
  let list = await jget(K.list, []);
  if (st.ver && st.ver !== (await jget(K.ver, 0))) { const r = await readList(cfg, 'pl-list', st.parts); list = r.items; await jset(K.list, list); await jset(K.ver, r.ver); }
  await jset(K.status, st);
  let saved = await fill(cfg, list, { max: 40, first: want ? [want] : [], until });
  // the notification can be a few seconds ahead of the text: wait for it as long as iOS allows
  while (want && Date.now() < until - 3000 && !isFresh(await getThread(want), list.find((t) => t.id === want))) { await sleep(1500); saved += await fill(cfg, list.filter((t) => t.id === want), { until }); }
  if (Date.now() < until) await syncPeople(cfg, st.av).catch(() => {});
  return saved > 0;
}
export function backgroundSync(want, ms = 24000) {
  if (!working) working = (live.sync ? live.sync(want, Date.now() + ms) : standalone(want, Date.now() + ms)).catch(() => false).finally(() => { working = null; });
  return working;
}
const findId = (x, depth = 0) => { // the mail id, wherever this iOS/Expo version puts the notification's data
  if (!x || depth > 5) return '';
  if (typeof x === 'string') { if (x[0] !== '{') return ''; try { return findId(JSON.parse(x), depth + 1); } catch { return ''; } }
  if (typeof x !== 'object') return '';
  if ((x.kind === 'mail' || x.kind === 'sync') && x.id) return String(x.id);
  for (const v of Object.values(x)) { const r = findId(v, depth + 1); if (r) return r; }
  return '';
};
const PUSH_TASK = 'postline-mail-arrived', TIMER_TASK = 'postline-mail-check';
if (Platform.OS !== 'web') {
  TaskManager.defineTask(PUSH_TASK, async ({ data }) => {
    if (AppState.currentState === 'active') return Notifications.BackgroundNotificationTaskResult.NoData; // the open app is already doing this
    return (await backgroundSync(findId(data))) ? Notifications.BackgroundNotificationTaskResult.NewData : Notifications.BackgroundNotificationTaskResult.NoData;
  });
  TaskManager.defineTask(TIMER_TASK, async () => { try { await backgroundSync(''); return BackgroundTask.BackgroundTaskResult.Success; } catch { return BackgroundTask.BackgroundTaskResult.Failed; } });
  Notifications.registerTaskAsync(PUSH_TASK).catch(() => {});
  BackgroundTask.registerTaskAsync(TIMER_TASK, { minimumInterval: 15 }).catch(() => {});
}
