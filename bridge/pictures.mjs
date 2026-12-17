// Profile pictures. The app cannot load them from Google on a Wi-Fi that only allows Apple, so the server downloads the ones Gmail
// shows and publishes them (sealed) in small groups: records pl-av-<n> = {email: base64}. A group is only rewritten when one of its
// people changed, so the app normally downloads each picture once. pl-state.av = [version of group 0, 1, ...].
import fs from 'node:fs';
import path from 'node:path';

const GROUP = 20, MAX = 500, RETRY = 7 * 86400000;

export function makePictures({ dir, ck, log }) {
  const file = path.join(dir, 'avatars.json');
  const P = (() => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return {}; } })();
  P.people ||= {};  // email -> {g: group, u: picture address, d: base64}
  P.vers ||= [];    // version per group
  P.tried ||= {};   // email -> when Gmail had no picture for it
  const dirty = new Set();
  const queue = new Map(); // email -> address waiting to be downloaded
  const save = () => { try { fs.writeFileSync(file, JSON.stringify(P)); } catch (e) { log('pictures save', e.message); } };
  const bare = (u) => String(u).replace(/=[\w-]+$/, '');

  function note(list) { // [{e, p}] seen on a Gmail page
    for (const { e, p } of list || []) {
      const em = String(e || '').toLowerCase();
      if (!em.includes('@') || !/^https:\/\/lh\d\.googleusercontent\.com\//.test(p || '')) continue;
      const cur = P.people[em];
      if (cur && cur.u === bare(p)) continue;
      if (!cur && Object.keys(P.people).length >= MAX) continue;
      queue.set(em, bare(p));
    }
  }
  let busy = false;
  async function work(mail) { // downloads what is waiting, then publishes the changed groups
    if (busy || !mail.image) return false;
    busy = true;
    let changed = false;
    try {
      for (const [em, u] of [...queue].slice(0, 40)) {
        queue.delete(em);
        try {
          const b = await mail.image(u + '=s96-p');
          if (b.length < 100 || b.length > 40000) { P.tried[em] = Date.now(); continue; }
          const cur = P.people[em];
          const g = cur ? cur.g : Math.floor(Object.keys(P.people).length / GROUP);
          P.people[em] = { g, u, d: b.toString('base64') }; dirty.add(g);
        } catch { P.tried[em] = Date.now(); }
      }
      if (dirty.size) {
        const groups = [...dirty];
        for (const g of groups) {
          const o = Object.fromEntries(Object.entries(P.people).filter(([, v]) => v.g === g).map(([k, v]) => [k, v.d]));
          const ver = Date.now();
          await ck.save([{ name: `pl-av-${g}`, json: ck.pack(o), ver }]);
          P.vers[g] = ver; dirty.delete(g); changed = true;
        }
        log(`pictures: ${Object.keys(P.people).length} people, ${groups.length} group(s) published`);
      }
      save();
    } catch (e) { log('pictures', String(e.message).split('\n')[0].slice(0, 90)); } finally { busy = false; }
    return changed;
  }
  const missing = (em) => !!em && em.includes('@') && !P.people[em] && !queue.has(em) && Date.now() - (P.tried[em] || 0) > RETRY && Object.keys(P.people).length < MAX;
  const none = (em) => { P.tried[em] = Date.now(); };
  return { note, work, missing, none, versions: () => Array.from(P.vers, (v) => v || 0), count: () => Object.keys(P.people).length };
}
