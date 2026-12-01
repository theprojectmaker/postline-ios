// Live attachment round trip through iCloud + the running bridge: upload a random file, send it to yourself with the app code path,
// wait for it in the synced inbox, read its attachment list, ask the bridge to download it, and compare the bytes. Then trash the test mail.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { loadConfig } from '../bridge/config.mjs';
import * as app from '../src/cloudcore.js';
const { ck } = loadConfig();
const d = Buffer.from(crypto.createPrivateKey(fs.readFileSync(ck.pemPath)).export({ format: 'jwk' }).d, 'base64url').toString('hex');
const cfg = { container: ck.container, environment: ck.environment, keyId: ck.keyId, d, k: ck.dataKey };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const t0 = Date.now(), el = () => Math.round((Date.now() - t0) / 1000) + 's';
const waitHandled = async (id, max = 180) => { for (let i = 0; i < max; i++) { const st = await app.readState(cfg); if (st && st.handled && st.handled[id]) return st.handled[id]; await sleep(1500); } return null; };
const st0 = await app.readState(cfg);
const arg = process.argv[2], mimeArg = process.argv[3] || 'application/octet-stream', fromFile = !!(arg && fs.existsSync(arg));
const data = fromFile ? fs.readFileSync(arg) : crypto.randomBytes(Number(arg || 700000)), sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const stamp = new Date().toISOString().slice(11, 19), subject = 'Postline attachment test ' + stamp, id = 'att-' + Date.now().toString(36), name = fromFile ? stamp.replace(/:/g, '') + '-' + path.basename(arg) : 'pl-test-' + stamp.replace(/:/g, '') + '.bin';
const { parts } = await app.putBlob(cfg, id + '-0', data.toString('base64'));
console.log(`[${el()}] uploaded ${data.length} bytes in ${parts} chunk(s)`);
await app.appendOps(cfg, [{ id, t: 'send', ts: Date.now(), to: st0.account, subject, body: 'Attachment test ' + stamp, att: [{ key: id + '-0', name, mime: mimeArg, size: data.length, parts }] }]);
const h = await waitHandled(id);
console.log(`[${el()}] send answered:`, JSON.stringify(h));
if (!h || !h.ok) process.exit(1);
let thread = null, detail = null;
for (let i = 0; i < 120 && !(detail && (detail.msgs || []).some((m) => (m.atts || []).length)); i++) {
  await sleep(2000);
  const st = await app.readState(cfg);
  const { items } = await app.readList(cfg, 'pl-list', st.parts);
  thread = items.find((x) => x.subject === subject);
  if (thread) detail = await app.readThread(cfg, thread.id);
}
console.log(`[${el()}] thread visible: ${!!thread}; attachments in its detail:`, detail ? JSON.stringify((detail.msgs || []).flatMap((m) => (m.atts || []).map((a) => ({ name: a.name, size: a.size, mime: a.mime })))) : 'none');
const att = detail && (detail.msgs || []).flatMap((m) => m.atts || []).find((a) => a.name === name);
if (!att) { console.log('FAIL: the sent message has no readable attachment'); if (thread) await app.appendOps(cfg, [{ id: id + 't', t: 'trash', th: thread.id, ts: Date.now() }]); process.exit(2); }
const id2 = 'dl-' + Date.now().toString(36);
await app.appendOps(cfg, [{ id: id2, t: 'att', ts: Date.now(), url: att.url, name: att.name, mime: att.mime }]);
const h2 = await waitHandled(id2);
console.log(`[${el()}] download answered:`, JSON.stringify(h2));
if (h2 && h2.ok) {
  const got = Buffer.from(await app.getBlob(cfg, id2, h2.parts), 'base64');
  console.log(`[${el()}] downloaded ${got.length} bytes (original ${data.length}); identical to the original: ${sha(got) === sha(data)}; looks like a web page instead of the file: ${/^s*<(!doctype|html)/i.test(got.subarray(0, 200).toString('latin1'))}; first bytes: ${got.subarray(0, 8).toString('hex')} vs ${data.subarray(0, 8).toString('hex')}`);
}
await app.appendOps(cfg, [{ id: id + 't', t: 'trash', th: thread.id, ts: Date.now() }]);
console.log(`[${el()}] queued trash for the test message`);
