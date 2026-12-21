// The compose pop-up: a card that slides up over the mailbox, people as chips with their picture, the quoted mail behind "•••".
// Whatever is typed is kept as a draft on this device until it is sent or discarded.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as Haptics from 'expo-haptics';
import * as DocumentPicker from 'expo-document-picker';
import * as ImagePicker from 'expo-image-picker';
import * as FS from 'expo-file-system/legacy';
import { T, hair } from './theme';
import { lastToken, looksEmail, matchContacts, parseAddr, senderName, uid, validEmails } from './util';
import { useMail } from './store';
import { Avatar, Icon, IconBtn, fileSize, press } from './ui';

const MAX = 8 * 1024 * 1024;
const closed = (v) => { const a = validEmails(v); return a.length ? a.join(', ') + ', ' : ''; }; // every address finished (shown as a chip)
const split = (v) => { const i = v.lastIndexOf(','); return { done: i < 0 ? [] : validEmails(v.slice(0, i)), typing: v.slice(i + 1).replace(/^\s+/, '') }; };

function People({ label, value, set, focused, onFocus, autoFocus, right, inputRef }) {
  const { done, typing } = split(value);
  const put = (list, t) => set((list.length ? list.join(', ') + ', ' : '') + t);
  const commit = () => { if (looksEmail(typing.trim())) put([...done, typing.trim()], ''); };
  const change = (t) => {
    if (/[,;\n]$/.test(t) || (/\s$/.test(t) && looksEmail(t.trim()))) { const x = t.replace(/[,;\s]+$/, ''); if (looksEmail(x)) return put([...done, x], ''); }
    if (/[,;]/.test(t)) return put([...done, ...validEmails(t).filter(looksEmail)], validEmails(t).filter((x) => !looksEmail(x)).join(' ')); // a pasted list
    return put(done, t);
  };
  const shown = focused ? done.slice(0, 40) : done.slice(0, 3);
  return (
    <View style={[c.field, { alignItems: 'flex-start' }]}>
      <Text style={[c.label, { marginTop: 16 }]}>{label}</Text>
      <View style={c.chips}>
        {shown.map((a, i) => {
          const ok = looksEmail(a);
          return (
            <Pressable key={a + i} onPress={() => put(done.filter((_, j) => j !== i), typing)} accessibilityLabel={'Remove ' + senderName(a)} style={[c.chip, !ok && { borderColor: T.red }]}>
              <Avatar who={a} size={24} />
              <Text numberOfLines={1} style={[c.chipT, !ok && { color: T.red }]}>{senderName(a)}</Text>
              {focused && <Icon name="close" size={14} color={T.faint} />}
            </Pressable>
          );
        })}
        {done.length > shown.length && <Text style={{ color: T.sub, fontSize: 14, paddingVertical: 8 }}>+{done.length - shown.length}</Text>}
        <TextInput ref={inputRef} value={typing} onChangeText={change} onFocus={onFocus} onBlur={commit} onSubmitEditing={commit} blurOnSubmit={false} autoFocus={autoFocus}
          onKeyPress={(e) => { if (e.nativeEvent.key === 'Backspace' && !typing && done.length) put(done.slice(0, -1), ''); }}
          keyboardType="email-address" autoCapitalize="none" autoCorrect={false} accessibilityLabel={label} style={c.typing} />
      </View>
      {right}
    </View>
  );
}

export function Compose({ draft, onClose }) {
  const { act, contacts, suggestRemote, status, saveDraft, dropDraft } = useMail();
  const ins = useSafeAreaInsets();
  const did = useRef(draft.draftId || uid()).current;
  const [focus, setFocus] = useState(draft.to ? 'body' : 'to');
  const [dirBusy, setDirBusy] = useState('');
  const [to, setTo] = useState(closed(draft.to));
  const [cc, setCc] = useState(closed(draft.cc));
  const [bcc, setBcc] = useState(closed(draft.bcc));
  const [subject, setSubject] = useState(draft.subject || '');
  const [body, setBody] = useState(draft.body || '');
  const [quote, setQuote] = useState(draft.quote || '');
  const [more, setMore] = useState(!!(draft.cc || draft.bcc));
  const [files, setFiles] = useState(draft.files || []);
  const bodyRef = useRef(null);
  const first = useRef(JSON.stringify([closed(draft.to), closed(draft.cc), closed(draft.bcc), draft.subject || '', draft.body || '', (draft.files || []).length])).current;
  const dirty = !!draft.draftId || !!draft.restored || JSON.stringify([to, cc, bcc, subject, body, files.length]) !== first;
  const pack = () => ({ to, cc, bcc, subject, body, quote, files, threadId: draft.threadId, inReplyTo: draft.inReplyTo, references: draft.references });
  const ended = useRef(false);
  useEffect(() => { // keep it safe while typing
    if (!dirty) return undefined;
    const t = setTimeout(() => { if (!ended.current) saveDraft({ id: did, ...pack() }); }, 1200);
    return () => clearTimeout(t);
  }, [to, cc, bcc, subject, body, quote, files, dirty]); // eslint-disable-line react-hooks/exhaustive-deps

  const addFiles = async (picked) => {
    const out = [...files];
    for (const p of picked) {
      let size = p.size || 0;
      if (!size) { try { const i = await FS.getInfoAsync(p.uri); size = i.size || 0; } catch { /* unknown */ } }
      out.push({ ...p, size });
    }
    if (out.length > 6) return Alert.alert('Too many files', 'Attach up to 6 files per message.');
    if (out.reduce((n, x) => n + (x.size || 0), 0) > MAX) return Alert.alert('Too big', 'Attachments can be up to 8 MB in total.');
    return setFiles(out);
  };
  const pickFiles = async () => { try { const r = await DocumentPicker.getDocumentAsync({ multiple: true, copyToCacheDirectory: true }); if (!r.canceled) await addFiles(r.assets.map((a) => ({ uri: a.uri, name: a.name, mime: a.mimeType || 'application/octet-stream', size: a.size || 0 }))); } catch (e) { Alert.alert('Could not open files', String(e.message || e)); } };
  const pickPhotos = async () => { try { const r = await ImagePicker.launchImageLibraryAsync({ allowsMultipleSelection: true, quality: 0.8, mediaTypes: ['images'] }); if (!r.canceled) await addFiles(r.assets.map((a, i) => ({ uri: a.uri, name: a.fileName || ('photo-' + Date.now() + '-' + i + '.jpg'), mime: a.mimeType || 'image/jpeg', size: a.fileSize || 0 }))); } catch (e) { Alert.alert('Could not open photos', String(e.message || e)); } };
  const attach = () => Alert.alert('Attach', undefined, [{ text: 'Photos', onPress: pickPhotos }, { text: 'Files', onPress: pickFiles }, { text: 'Cancel', style: 'cancel' }]);

  // ---- suggestions for the field being typed in
  const sets = { to: setTo, cc: setCc, bcc: setBcc };
  const token = sets[focus] ? lastToken({ to, cc, bcc }[focus]) : '';
  const taken = [...validEmails(to), ...validEmails(cc), ...validEmails(bcc)];
  const all = useMemo(() => (token ? matchContacts(contacts, token, 5000, taken) : []), [contacts, token, to, cc, bcc]); // eslint-disable-line react-hooks/exhaustive-deps
  const picks = all.slice(0, 6);
  const choose = (p) => { Haptics.selectionAsync().catch(() => {}); sets[focus]((v) => { const { done } = split(v); return [...done, p.n ? `${p.n.replace(/[<>,;"]/g, '')} <${p.e}>` : p.e].join(', ') + ', '; }); };
  const addAll = () => { // into Bcc, so replies are not sent to the whole list
    const group = all.slice(0, 100), from = focus;
    setMore(true);
    if (from !== 'bcc') sets[from]((v) => { const { done } = split(v); return done.length ? done.join(', ') + ', ' : ''; });
    setBcc((v) => [...split(v).done, ...group.map((p) => p.e)].join(', ') + ', ');
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
  };
  const asked = useRef({});
  const ask = async (q) => { setDirBusy(q); try { await suggestRemote(q); } finally { setDirBusy((b) => (b === q ? '' : b)); } };
  useEffect(() => {
    if (token.length < 3 || token.includes('@') || picks.length >= 3 || asked.current[token]) return undefined;
    const t = setTimeout(() => { asked.current[token] = 1; ask(token); }, 500);
    return () => clearTimeout(t);
  }, [token]); // eslint-disable-line react-hooks/exhaustive-deps

  const ready = taken.length > 0;
  const send = () => {
    if (ended.current) return undefined;
    const tos = validEmails(to), ccs = validEmails(cc), bccs = validEmails(bcc);
    if (!tos.length && !bccs.length) return Alert.alert('Add a recipient', 'Type a name or an email address in To.');
    if (tos.length + ccs.length + bccs.length > 100) return Alert.alert('Too many recipients', 'Send to at most 100 people per message (Gmail limits bulk mail).');
    const bad = [...tos, ...ccs, ...bccs].find((x) => !looksEmail(x));
    if (bad) return Alert.alert('Check the address', `“${bad}” doesn’t look like an email address.`);
    const go = () => {
      if (ended.current) return; // several taps while the phone was busy are still one message
      ended.current = true; dropDraft(did);
      act.send({ to: tos.join(', '), cc: ccs.join(', '), bcc: bccs.join(', '), subject, body: body + (quote || ''), threadId: draft.threadId, inReplyTo: draft.inReplyTo, references: draft.references, files, draft: pack() });
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {}); onClose();
    };
    if (!subject.trim() && !draft.threadId) return Alert.alert('Send without a subject?', undefined, [{ text: 'Cancel', style: 'cancel' }, { text: 'Send', onPress: go }]);
    return go();
  };
  const close = () => {
    ended.current = true;
    if (dirty && (taken.length || subject.trim() || body.trim() || files.length)) { saveDraft({ id: did, ...pack() }); onClose('saved', did); } else { dropDraft(did); onClose(); }
  };
  const discard = () => { const go = () => { ended.current = true; dropDraft(did); onClose('discarded'); }; if (!dirty) return go(); return Alert.alert('Discard this message?', undefined, [{ text: 'Keep editing', style: 'cancel' }, { text: 'Discard', style: 'destructive', onPress: go }]); };
  const account = (status && status.account) || 'me';
  const title = draft.threadId ? (validEmails(cc).length ? 'Reply all' : 'Reply') : /^fwd:/i.test(draft.subject || '') ? 'Forward' : 'New message';
  return (
    <Modal visible animationType="slide" presentationStyle="pageSheet" allowSwipeDismissal={false} onRequestClose={close}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1, backgroundColor: T.bg }}>
        <View style={c.grab} />
        <View style={c.bar}>
          <IconBtn name="close" onPress={close} label="Close and keep as draft" />
          <Text style={c.title} numberOfLines={1}>{title}</Text>
          <IconBtn name="delete-outline" onPress={discard} label="Discard" />
          <IconBtn name="attach-file" onPress={attach} label="Attach" />
          <Pressable onPress={press(send)} accessibilityLabel="Send" style={({ pressed }) => [c.send, !ready && { backgroundColor: T.fill }, pressed && { opacity: 0.8 }]}><Icon name="send" size={20} color={ready ? '#fff' : T.faint} /></Pressable>
        </View>
        <ScrollView keyboardShouldPersistTaps="handled" keyboardDismissMode="interactive" contentContainerStyle={{ paddingBottom: ins.bottom + 40 }}>
          <People label="To" value={to} set={setTo} focused={focus === 'to'} onFocus={() => setFocus('to')} autoFocus={!draft.to}
            right={<IconBtn name={more ? 'expand-less' : 'expand-more'} onPress={() => setMore(!more)} label="Show Cc and Bcc" />} />
          {more && <People label="Cc" value={cc} set={setCc} focused={focus === 'cc'} onFocus={() => setFocus('cc')} />}
          {more && <People label="Bcc" value={bcc} set={setBcc} focused={focus === 'bcc'} onFocus={() => setFocus('bcc')} />}
          {token.length >= 1 && (
            <View style={c.picks}>
              {picks.map((p) => (
                <Pressable key={p.e} onPress={() => choose(p)} style={({ pressed }) => [c.pick, pressed && { backgroundColor: T.read }]}>
                  <Avatar who={p.n ? `${p.n} <${p.e}>` : p.e} size={38} />
                  <View style={{ flex: 1 }}>
                    <Text style={c.pickN} numberOfLines={1}>{p.n || p.e.split('@')[0]}</Text>
                    <Text style={c.pickE} numberOfLines={1}>{p.e}</Text>
                  </View>
                </Pressable>
              ))}
              {token.length >= 2 && all.length >= 2 && (
                <Pressable onPress={addAll} style={c.pick}>
                  <Icon name="group-add" size={22} color={T.tint} style={{ width: 38, textAlign: 'center' }} />
                  <Text style={c.pickA}>Add all {Math.min(all.length, 100)} matching “{token}” to Bcc{all.length > 100 ? ` (first 100 of ${all.length})` : ''}</Text>
                </Pressable>
              )}
              {token.length >= 2 && (
                <Pressable onPress={() => ask(token)} disabled={!!dirBusy} style={c.pick}>
                  {dirBusy === token ? <ActivityIndicator style={{ width: 38 }} /> : <Icon name="search" size={22} color={T.tint} style={{ width: 38, textAlign: 'center' }} />}
                  <Text style={c.pickA}>{dirBusy === token ? 'Searching the school directory…' : `${picks.length ? 'Search' : 'No match yet. Search'} the school directory for “${token}”`}</Text>
                </Pressable>
              )}
            </View>
          )}
          <View style={c.field}><Text style={c.label}>From</Text><Text style={{ flex: 1, fontSize: 16, color: T.ink }} numberOfLines={1}>{account}</Text></View>
          <View style={c.field}><TextInput value={subject} onChangeText={setSubject} onFocus={() => setFocus('subject')} placeholder="Subject" placeholderTextColor={T.faint} returnKeyType="next" onSubmitEditing={() => bodyRef.current && bodyRef.current.focus()} style={c.subject} /></View>
          <TextInput ref={bodyRef} value={body} onChangeText={setBody} onFocus={() => setFocus('body')} multiline scrollEnabled={false} autoFocus={!!draft.to} textAlignVertical="top" style={[c.body, { minHeight: files.length || quote ? 140 : 320 }]} placeholder="Compose email" placeholderTextColor={T.faint} />
          {files.map((x, i) => (
            <View key={i} style={c.file}>
              <Icon name={/^image\//.test(x.mime) ? 'image' : 'insert-drive-file'} size={20} color={/^image\//.test(x.mime) ? T.red : T.tint} />
              <Text style={{ flex: 1, color: T.ink, fontSize: 14 }} numberOfLines={1}>{x.name}</Text>
              <Text style={{ color: T.faint, fontSize: 12 }}>{fileSize(x.size)}</Text>
              <IconBtn name="close" size={20} onPress={() => setFiles(files.filter((_, j) => j !== i))} label="Remove attachment" />
            </View>
          ))}
          {!!quote && <Pressable onPress={press(() => { setBody(body + quote); setQuote(''); })} hitSlop={8} style={c.dots} accessibilityLabel="Show quoted text"><Icon name="more-horiz" size={20} color={T.sub} /></Pressable>}
        </ScrollView>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const c = StyleSheet.create({
  grab: { alignSelf: 'center', width: 36, height: 5, borderRadius: 3, backgroundColor: '#C4C7C5', marginTop: 8 },
  bar: { flexDirection: 'row', alignItems: 'center', paddingLeft: 6, paddingRight: 14, height: 56 },
  title: { flex: 1, fontSize: 19, color: T.ink, marginLeft: 4 },
  send: { width: 44, height: 44, borderRadius: 22, backgroundColor: T.tint, alignItems: 'center', justifyContent: 'center', paddingLeft: 3, marginLeft: 4 },
  field: { flexDirection: 'row', alignItems: 'center', paddingLeft: 18, paddingRight: 6, minHeight: 52, borderBottomWidth: hair, borderBottomColor: T.line },
  label: { width: 50, color: T.faint, fontSize: 15 },
  chips: { flex: 1, minWidth: 0, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6, paddingVertical: 8 },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 7, height: 34, maxWidth: 230, paddingLeft: 4, paddingRight: 11, borderRadius: 17, borderWidth: 1, borderColor: '#C4C7C5' },
  chipT: { fontSize: 14, color: T.ink, flexShrink: 1 },
  typing: { outlineWidth: 0, outlineStyle: 'none', flexGrow: 1, flexBasis: 90, minWidth: 0, height: 36, fontSize: 16, color: T.text, paddingVertical: 0 },
  subject: { outlineWidth: 0, outlineStyle: 'none', flex: 1, minWidth: 0, fontSize: 17, color: T.text, paddingVertical: 14 },
  body: { outlineWidth: 0, outlineStyle: 'none', fontSize: 16, color: T.text, paddingHorizontal: 18, paddingTop: 16, paddingBottom: 12, lineHeight: 23 },
  picks: { borderBottomWidth: hair, borderBottomColor: T.line, paddingVertical: 4 },
  pick: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 18, paddingVertical: 8 },
  pickN: { fontSize: 15, color: T.ink, fontWeight: '500' }, pickE: { fontSize: 13, color: T.faint }, pickA: { color: T.tint, fontSize: 14, flex: 1 },
  file: { flexDirection: 'row', alignItems: 'center', gap: 10, marginHorizontal: 18, marginTop: 8, paddingLeft: 14, height: 48, borderRadius: 14, borderWidth: 1, borderColor: T.line },
  dots: { alignSelf: 'flex-start', marginLeft: 18, marginTop: 12, paddingHorizontal: 10, borderRadius: 10, backgroundColor: '#E8EAED' },
});
