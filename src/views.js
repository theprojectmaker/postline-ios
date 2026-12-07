// Mail screens, styled like the Gmail app: search pill + drawer, thread list with letter avatars, conversation, compose.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Animated, Easing, FlatList, KeyboardAvoidingView, Modal, PanResponder, Platform, Pressable, RefreshControl, ScrollView, StyleSheet, Text, TextInput, View, useWindowDimensions, Linking } from 'react-native';
import { MaterialIcons, MaterialCommunityIcons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as Haptics from 'expo-haptics';
import * as DocumentPicker from 'expo-document-picker';
import * as ImagePicker from 'expo-image-picker';
import * as Sharing from 'expo-sharing';
import * as FS from 'expo-file-system/legacy';
import { T, hair, avatarColor, UI_REV } from './theme';
import { fullDate, fwdPrefix, initial, lastToken, listDate, looksEmail, matchContacts, parseAddr, splitQuote, quoteFor, replaceLastToken, rePrefix, senderName, validEmails } from './util';
import { useMail } from './store';

export const BOXES = [
  { key: 'inbox', name: 'Inbox', icon: 'inbox', test: (t) => (t.flags || []).includes('inbox') },
  { key: 'star', name: 'Starred', icon: 'star-border', test: (t) => (t.flags || []).includes('star') },
  { key: 'sent', name: 'Sent', icon: 'send', test: (t) => (t.flags || []).includes('sent') },
  { key: 'all', name: 'All mail', icon: 'mail-outline', test: () => true },
];
const topPad = (ins) => (ins.top > 30 ? ins.top - 12 : ins.top) + 6; // status bar is hidden: use the space, but stay clear of the camera island
const press = (fn) => () => { Haptics.selectionAsync().catch(() => {}); fn(); };
const Icon = ({ name, size = 24, color = T.sub, style }) => <MaterialIcons name={name} size={size} color={color} style={style} />;

function IconBtn({ name, onPress, color = T.sub, disabled, size = 24, label }) {
  return (
    <Pressable onPress={press(onPress)} disabled={disabled} hitSlop={4} accessibilityLabel={label} style={({ pressed }) => [{ padding: 10, borderRadius: 24, backgroundColor: pressed ? '#0000000F' : 'transparent', opacity: disabled ? 0.35 : 1 }]}>
      <Icon name={name} size={size} color={color} />
    </Pressable>
  );
}
const connText = (cfg, online, status) => (!cfg ? 'No iCloud key in this build' : online ? 'Connected through iCloud' : status ? 'The Postline server is offline' : 'Waiting for the bridge');
const Avatar = ({ who, size = 40 }) => (
  <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: avatarColor(parseAddr(who).email), alignItems: 'center', justifyContent: 'center' }}>
    <Text style={{ color: '#fff', fontSize: size * 0.45, fontWeight: '500' }}>{initial(who)}</Text>
  </View>
);

// ---------- status banner (connection problems, failed sends)
export function Banner() {
  const { net, online, failed, status, dismissFailed, retryFailed, cfg } = useMail();
  const ins = useSafeAreaInsets();
  const rows = [];
  if (status && status.needsSignIn) rows.push({ k: 'signin', c: T.red, t: 'The server lost its Gmail login, so mail is paused until it is signed in again.' });
  if (!cfg) rows.push({ k: 'nokey', c: T.red, t: 'This build has no iCloud key. Install the latest TestFlight build.' });
  else if (!net.ok && net.at) rows.push({ k: 'net', c: T.amber, t: 'Can’t reach iCloud right now. Showing saved mail.' });
  else if (status && !online) rows.push({ k: 'pc', c: T.amber, t: 'The Postline server is offline. New mail is paused; anything you send will go out when it’s back.' });
  else if (!status && net.at && net.ok) rows.push({ k: 'wait', c: T.amber, t: 'Waiting for the Postline server to publish your mail.' });
  failed.filter((f) => Date.now() - (f.op.ts || 0) < 1800000).forEach((f) => rows.push({ k: f.op.id, c: T.red, t: `${f.op.t === 'send' ? 'Message to ' + (f.op.to || '').slice(0, 30) : f.op.t === 'att' ? 'Opening the attachment' : 'A change'} failed: ${f.err}`, f }));
  if (!rows.length) return null;
  return (
    <View style={{ paddingTop: ins.top, backgroundColor: T.bg }}>
      {rows.map((r) => (
        <View key={r.k} style={[st.banner, { backgroundColor: r.c + '1F' }]}>
          <Icon name={r.f ? 'error-outline' : 'info-outline'} size={18} color={r.c} />
          <Text style={[st.bannerText, { color: T.text }]}>{r.t}</Text>
          {r.f && (<>
            <Pressable onPress={() => retryFailed(r.f)} hitSlop={8}><Text style={st.bannerBtn}>Retry</Text></Pressable>
            <Pressable onPress={() => dismissFailed(r.f.op.id)} hitSlop={8}><Icon name="close" size={18} color={T.sub} /></Pressable>
          </>)}
        </View>
      ))}
    </View>
  );
}

// ---------- drawer (the hamburger menu): Gmail logo + mailboxes
export function Drawer({ open, onClose, box, setBox, onSettings }) {
  // A native overlay window (Modal): it is always on top of everything and needs no animation machinery, so it cannot end up hidden.
  const { list, status, online, cfg, act } = useMail();
  const ins = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const W = Math.min(320, Math.round(width * 0.85));
  useEffect(() => { if (open) act.diag('menu opened (overlay window)'); }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const unread = status ? status.unread : list.filter((t) => t.unread && (t.flags || []).includes('inbox')).length;
  return (
    <Modal transparent visible={open} animationType="fade" onRequestClose={onClose} statusBarTranslucent supportedOrientations={['portrait', 'landscape', 'landscape-left', 'landscape-right']}>
      <View style={{ flex: 1, flexDirection: 'row' }}>
        <View style={[st.drawerPanel, { width: W, paddingTop: topPad(ins) }]}>
          <ScrollView contentContainerStyle={{ paddingBottom: 24 }}>
            <View style={st.drawerHead}>
              <MaterialCommunityIcons name="gmail" size={30} color={T.logo} />
              <Text style={st.drawerLogo}>Gmail</Text>
            </View>
            {BOXES.map((b) => {
              const sel = box === b.key, n = b.key === 'inbox' ? unread : 0;
              return (
                <Pressable key={b.key} onPress={press(() => { setBox(b.key); onClose(); })} style={({ pressed }) => [st.drawerRow, sel && { backgroundColor: T.tintSoft }, pressed && !sel && { backgroundColor: '#0000000F' }]}>
                  <Icon name={b.icon} size={24} color={sel ? T.chipInk : T.sub} style={{ width: 40 }} />
                  <Text style={[st.drawerLabel, sel && { fontWeight: '700', color: T.chipInk }]}>{b.name}</Text>
                  {n > 0 && <Text style={[st.drawerCount, sel && { fontWeight: '700', color: T.chipInk }]}>{n}</Text>}
                </Pressable>
              );
            })}
            <View style={{ height: hair, backgroundColor: T.line, marginVertical: 12, marginLeft: 16 }} />
            <Pressable onPress={press(() => { onClose(); setTimeout(() => onSettings && onSettings(), 350); })} style={({ pressed }) => [st.drawerRow, pressed && { backgroundColor: '#0000000F' }]}>
              <Icon name="settings" size={24} color={T.sub} style={{ width: 40 }} />
              <Text style={st.drawerLabel}>Settings</Text>
            </Pressable>
            <View style={{ height: hair, backgroundColor: T.line, marginVertical: 12, marginLeft: 16 }} />
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 28 }}>
              <View style={{ width: 9, height: 9, borderRadius: 5, backgroundColor: !cfg ? T.red : online ? T.green : T.amber }} />
              <Text style={{ color: T.faint, fontSize: 13, flex: 1 }}>{connText(cfg, online, status)}</Text>
            </View>
          </ScrollView>
        </View>
        <Pressable style={{ flex: 1, backgroundColor: '#00000066' }} onPress={onClose} accessibilityLabel="Close menu" />
      </View>
    </Modal>
  );
}

// ---------- account sheet (tap your picture): who you are + connection health
export function AccountSheet({ open, onClose }) {
  const { status, online, cfg, refresh } = useMail();
  const email = (status && status.account) || 'Postline';
  return (
    <Modal transparent visible={open} animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <Pressable style={st.sheetScrim} onPress={onClose}>
        <Pressable style={st.sheet} onPress={() => {}}>
          <View style={{ alignItems: 'center', paddingVertical: 8 }}>
            <Avatar who={email} size={64} />
            <Text style={{ fontSize: 18, color: T.ink, marginTop: 12 }}>{email}</Text>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 8 }}>
              <View style={{ width: 9, height: 9, borderRadius: 5, backgroundColor: !cfg ? T.red : online ? T.green : T.amber }} />
              <Text style={{ color: T.sub, fontSize: 14 }}>{connText(cfg, online, status)}</Text>
            </View>
          </View>
          <Pressable onPress={() => { refresh(); onClose(); }} style={({ pressed }) => [st.outBtn, { alignSelf: 'center', marginTop: 16 }, pressed && { backgroundColor: '#0000000F' }]}>
            <Icon name="refresh" size={18} color={T.sub} /><Text style={st.outBtnT}>Refresh now</Text>
          </Pressable>
          <Text style={{ textAlign: 'center', color: T.faint, fontSize: 12, marginTop: 14 }}>Interface {UI_REV}</Text>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

// ---------- settings: where the mail server runs, connection health, notifications, version
const fmtDur = (ms) => { const m = Math.floor(ms / 60000); if (m < 1) return 'less than a minute'; if (m < 60) return m + ' min'; const h = Math.floor(m / 60); if (h < 48) return h + ' h ' + (m % 60) + ' min'; return Math.floor(h / 24) + ' days'; };
function SRow({ icon, title, sub, color = T.sub, right, onPress }) {
  return (
    <Pressable disabled={!onPress} onPress={onPress ? press(onPress) : undefined} style={({ pressed }) => [{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 20, paddingVertical: 14, gap: 16 }, pressed && { backgroundColor: '#0000000F' }]}>
      <Icon name={icon} size={24} color={color} />
      <View style={{ flex: 1 }}>
        <Text style={{ fontSize: 16, color: T.ink }}>{title}</Text>
        {!!sub && <Text style={{ fontSize: 13, color: T.faint, marginTop: 2 }}>{sub}</Text>}
      </View>
      {right}
    </Pressable>
  );
}
export function SettingsSheet({ open, onClose }) {
  const { status, online, cfg, refresh, act } = useMail();
  const ins = useSafeAreaInsets();
  const [, tick] = useState(0);
  useEffect(() => { if (!open) return undefined; const t = setInterval(() => tick((n) => n + 1), 1000); return () => clearInterval(t); }, [open]);
  const where = status && status.where;
  const place = !status ? 'Not known yet' : where === 'cloud' ? 'Google Cloud server' : where === 'pc' ? 'Your PC' : 'Unknown (the server runs an older version)';
  const seen = status ? Math.max(0, Math.round((Date.now() - status.ts) / 1000)) : null;
  const [tested, setTested] = useState(false);
  return (
    <Modal visible={open} animationType="slide" presentationStyle="fullScreen" onRequestClose={onClose}>
      <View style={{ flex: 1, backgroundColor: T.bg }}>
        <View style={[st.convBar, { paddingTop: topPad(ins) - 2 }]}>
          <IconBtn name="arrow-back" onPress={onClose} label="Close settings" />
          <Text style={{ fontSize: 20, color: T.ink, marginLeft: 6 }}>Settings</Text>
        </View>
        <ScrollView contentContainerStyle={{ paddingBottom: ins.bottom + 30 }}>
          <Text style={st.setHead}>Mail server</Text>
          <SRow icon={where === 'pc' ? 'computer' : 'cloud'} color={online ? T.green : T.amber} title={'Running on: ' + place} sub={!cfg ? 'No iCloud key in this build' : online ? 'Online, connected through iCloud' : status ? 'Not answering right now' : 'Waiting for the first answer'} />
          {!!(status && status.host) && <SRow icon="dns" title="Machine" sub={status.host + (status.src ? '  ·  ' + (status.src === 'pc' ? 'main copy' : 'backup copy') : '')} />}
          {!!(status && status.since) && <SRow icon="schedule" title="Running for" sub={fmtDur(Date.now() - status.since)} />}
          <SRow icon="favorite-border" title="Last heartbeat" sub={seen === null ? 'None yet' : seen + ' s ago'} />
          <View style={st.setLine} />
          <Text style={st.setHead}>Notifications</Text>
          <SRow icon="notifications-none" title="Devices registered" sub={status && status.push !== undefined ? String(status.push) : 'Not known yet'} />
          <SRow icon="notification-add" title={tested ? 'Test notification sent' : 'Send a test notification'} sub="Arrives in a few seconds if notifications are working" onPress={() => { act.pushTest(); setTested(true); setTimeout(() => setTested(false), 6000); }} />
          <View style={st.setLine} />
          <Text style={st.setHead}>Account</Text>
          <SRow icon="account-circle" title={(status && status.account) || 'Postline'} sub="Your school Gmail" />
          <View style={st.setLine} />
          <Text style={st.setHead}>About</Text>
          <SRow icon="info-outline" title="Interface" sub={UI_REV} />
          <SRow icon="refresh" title="Refresh now" sub="Ask the server for the latest mail" onPress={() => refresh()} />
        </ScrollView>
      </View>
    </Modal>
  );
}

// ---------- thread list
function SwipeRow({ onArchive, bg, children }) {
  const x = useRef(new Animated.Value(0)).current;
  const [dragging, setDragging] = useState(false);
  useEffect(() => { const id = x.addListener(({ value }) => setDragging(Math.abs(value) > 2)); return () => x.removeListener(id); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const w = useRef(360);
  const cb = useRef(onArchive); cb.current = onArchive;
  const back = () => Animated.spring(x, { toValue: 0, useNativeDriver: true, friction: 8, tension: 90 }).start();
  const pan = useMemo(() => PanResponder.create({
    onMoveShouldSetPanResponderCapture: (_, g) => Math.abs(g.dx) > 14 && Math.abs(g.dx) > Math.abs(g.dy) * 2,
    onPanResponderTerminationRequest: () => false,
    onPanResponderMove: (_, g) => x.setValue(g.dx),
    onPanResponderRelease: (_, g) => {
      if (Math.abs(g.dx) > w.current * 0.3 || (Math.abs(g.vx) > 0.8 && Math.abs(g.dx) > 50)) {
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
        Animated.timing(x, { toValue: (g.dx > 0 ? 1 : -1) * w.current, duration: 150, easing: Easing.out(Easing.quad), useNativeDriver: true }).start(() => { cb.current(); setTimeout(back, 120); });
      } else back();
    },
    onPanResponderTerminate: back,
  }), []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <View onLayout={(e) => { w.current = e.nativeEvent.layout.width || 360; }} style={{ overflow: 'hidden' }}>
      {dragging && (
        <View pointerEvents="none" style={st.swipeBg}>
          <Animated.View style={{ opacity: x.interpolate({ inputRange: [0, 40], outputRange: [0, 1], extrapolate: 'clamp' }) }}><Icon name="archive" size={26} color="#fff" /></Animated.View>
          <Animated.View style={{ opacity: x.interpolate({ inputRange: [-40, 0], outputRange: [1, 0], extrapolate: 'clamp' }) }}><Icon name="archive" size={26} color="#fff" /></Animated.View>
        </View>
      )}
      <Animated.View {...pan.panHandlers} style={{ backgroundColor: bg, transform: [{ translateX: x }] }}>{children}</Animated.View>
    </View>
  );
}

function Row({ t, selected, onOpen, selecting, picked, onPick }) {
  const { act } = useMail();
  const star = (t.flags || []).includes('star');
  const sentBox = (t.flags || []).includes('sent') && !(t.flags || []).includes('inbox');
  const u = !!t.unread;
  const stub = String(t.id).startsWith('local-'); // a message Gmail just confirmed; the real copy replaces it in a moment
  return (
    <SwipeRow bg={picked || selected ? T.tintSoft : u ? T.bg : T.read} onArchive={() => { if (!stub && !selecting) act.archive(t.id); }}>
    <Pressable onPress={press(() => { if (stub) return; if (selecting) onPick(t.id); else onOpen(t.id); })} onLongPress={() => { if (!stub) { Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {}); onPick(t.id); } }} delayLongPress={350} style={({ pressed }) => [st.row, { backgroundColor: picked ? T.tintSoft : selected ? T.tintSoft : u ? T.bg : T.read }, pressed && !selected && !picked && { backgroundColor: '#E8EDF5' }]}>
      {picked ? <View style={{ width: 40, height: 40, borderRadius: 20, backgroundColor: T.tint, alignItems: 'center', justifyContent: 'center' }}><Icon name="check" size={22} color="#fff" /></View> : <Avatar who={t.from} />}
      <View style={{ flex: 1, marginLeft: 14 }}>
        <View style={{ flexDirection: 'row', alignItems: 'baseline' }}>
          <Text numberOfLines={1} style={[st.from, u ? { fontWeight: '700', color: T.ink } : { color: T.sub }]}>{t.who && t.n > 1 ? t.who : (sentBox ? 'To: ' : '') + senderName(t.from)}</Text>
          {t.n > 1 && <Text style={st.cnt}> {t.n}</Text>}
          <View style={{ flex: 1 }} />
          {t.att ? <Icon name="attach-file" size={15} color={T.faint} style={{ marginRight: 2 }} /> : null}
          <Text style={[st.when, u && { color: T.ink, fontWeight: '700' }]}>{listDate(t.date)}</Text>
        </View>
        <View style={{ flexDirection: 'row', alignItems: 'flex-start' }}>
          <View style={{ flex: 1 }}>
            <Text numberOfLines={1} style={[st.subj, u ? { fontWeight: '700', color: T.ink } : { color: T.sub }]}>{t.subject}</Text>
            <Text numberOfLines={1} style={st.snip}>{t.snippet}</Text>
          </View>
          <View style={{ alignItems: 'center', marginLeft: 8, marginTop: -2 }}>
            <Pressable onPress={press(() => { if (!stub) act.star(t.id, !star); })} hitSlop={10}>
              <Icon name={star ? 'star' : 'star-border'} size={22} color={star ? T.star : T.outline} />
            </Pressable>
          </View>
        </View>
      </View>
    </Pressable>
    </SwipeRow>
  );
}

export function ThreadList({ box, openId, onOpen, onMenu, onAvatar, onCompose, wide }) {
  const { list, refresh, net, search, cfg, status } = useMail();
  const ins = useSafeAreaInsets();
  const def = BOXES.find((b) => b.key === box) || BOXES[0];
  const [q, setQ] = useState('');
  const [searching, setSearching] = useState(false);
  const [filt, setFilt] = useState(null);   // 'unread' | 'att' | 'star' | null
  const [sel, setSel] = useState([]);       // ids picked with a long press
  const [remote, setRemote] = useState(null); // {q, items|null(loading)|err}
  const abort = useRef(null);
  const items = useMemo(() => {
    let base = list.filter(def.test);
    if (filt === 'unread') base = base.filter((t) => t.unread);
    else if (filt === 'att') base = base.filter((t) => t.att);
    else if (filt === 'star') base = base.filter((t) => (t.flags || []).includes('star'));
    const needle = q.trim().toLowerCase();
    if (!needle) return base;
    return base.filter((t) => `${t.subject} ${t.from} ${t.snippet}`.toLowerCase().includes(needle));
  }, [list, def, q, filt]);
  const { act: A } = useMail();
  const pick = (id) => setSel((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));
  const bulk = (fn) => { sel.forEach((id) => fn(id)); setSel([]); };
  const anyUnread = sel.some((id) => (list.find((t) => t.id === id) || {}).unread);
  const runRemote = async () => {
    const s = q.trim(); if (!s) return;
    abort.current && (abort.current.aborted = true);
    const sig = { aborted: false }; abort.current = sig;
    setRemote({ q: s, items: null });
    try { const r = await search(s, sig); if (!sig.aborted) setRemote({ q: s, items: r || [], timeout: !r }); }
    catch (e) { if (!sig.aborted) setRemote({ q: s, items: [], err: e.message }); }
  };
  useEffect(() => { if (!q.trim()) { abort.current && (abort.current.aborted = true); setRemote(null); } }, [q]);
  const [refreshing, setRefreshing] = useState(false);
  const data = remote && remote.q === q.trim() && remote.items ? remote.items : items;
  return (
    <View style={{ flex: 1, backgroundColor: T.bg }}>
      <View style={{ paddingTop: topPad(ins), paddingHorizontal: 12, paddingBottom: 4 }}>
        {sel.length > 0 ? (
          <View style={[st.pill, { backgroundColor: T.tintSoft }]}>
            <IconBtn name="close" onPress={() => setSel([])} label="Cancel selection" />
            <Text style={{ flex: 1, fontSize: 18, color: T.chipInk, fontWeight: '500', marginLeft: 4 }}>{sel.length} selected</Text>
            <IconBtn name="archive" onPress={() => bulk((id) => A.archiveNow(id))} label="Archive" />
            <IconBtn name="delete-outline" onPress={() => bulk((id) => A.trashNow(id))} label="Delete" />
            <IconBtn name={anyUnread ? 'drafts' : 'mark-email-unread'} onPress={() => bulk((id) => A.markRead(id, anyUnread))} label={anyUnread ? 'Mark as read' : 'Mark as unread'} />
          </View>
        ) : (
        <View style={st.pill}>
          <IconBtn name="menu" onPress={onMenu} label="Menu" />
          <TextInput value={q} onChangeText={setQ} placeholder="Search in mail" placeholderTextColor={T.faint} returnKeyType="search" onFocus={() => setSearching(true)} onBlur={() => setSearching(false)} onSubmitEditing={runRemote} style={st.pillInput} autoCorrect={false} autoCapitalize="none" />
          {!!q ? <IconBtn name="close" onPress={() => setQ('')} label="Clear" /> : (
            <Pressable onPress={press(onAvatar)} hitSlop={6} style={{ marginRight: 8 }} accessibilityLabel="Account">
              <Avatar who={(status && status.account) || 'P'} size={32} />
            </Pressable>
          )}
        </View>
        )}
        {sel.length === 0 && (searching || !!q || !!filt) && (
          <ScrollView horizontal keyboardShouldPersistTaps="always" showsHorizontalScrollIndicator={false} style={{ marginTop: 10 }} contentContainerStyle={{ gap: 8, paddingRight: 8 }}>
            {[['unread', 'Unread'], ['att', 'Attachments'], ['star', 'Starred']].map(([k, label]) => (
              <Pressable key={k} onPress={press(() => setFilt(filt === k ? null : k))} style={[st.chipF, filt === k && { backgroundColor: T.tintSoft, borderColor: T.tintSoft }]}>
                {filt === k && <Icon name="check" size={16} color={T.chipInk} style={{ marginRight: 4 }} />}
                <Text style={{ fontSize: 14, color: filt === k ? T.chipInk : T.sub }}>{label}</Text>
              </Pressable>
            ))}
          </ScrollView>
        )}
        {!!q.trim() && (
          <Pressable onPress={runRemote} style={{ paddingVertical: 10, paddingHorizontal: 8 }}>
            <Text style={{ color: T.tint, fontSize: 14 }}>
              {remote && remote.q === q.trim() ? (remote.items === null ? 'Searching all of Gmail…' : remote.err ? `Search failed: ${remote.err}` : remote.timeout ? 'No answer from the server — tap to retry' : `Gmail search: ${remote.items.length} result${remote.items.length === 1 ? '' : 's'}`) : 'Search all of Gmail for “' + q.trim() + '”'}
            </Text>
          </Pressable>
        )}
      </View>
      <Text style={st.boxLabel}>{def.key === 'inbox' ? 'Primary' : def.name}</Text>
      <FlatList
        data={data} keyExtractor={(t) => t.id} keyboardDismissMode="on-drag"
        extraData={sel} renderItem={({ item }) => <Row t={item} selected={wide && openId === item.id} onOpen={onOpen} selecting={sel.length > 0} picked={sel.includes(item.id)} onPick={pick} />}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={async () => { setRefreshing(true); await refresh(); setRefreshing(false); }} />}
        ListEmptyComponent={<View style={{ padding: 40, alignItems: 'center' }}>
          {!cfg ? <Text style={st.empty}>This build has no iCloud key.</Text>
            : net.busy && !list.length ? <ActivityIndicator /> : <Text style={st.empty}>{q ? 'No matches' : list.length ? `Nothing in ${def.name}` : 'Your mail will appear here once the server has synced.'}</Text>}
        </View>}
        contentContainerStyle={{ paddingBottom: ins.bottom + 96 }}
      />
      <Pressable onPress={press(() => onCompose())} style={({ pressed }) => [st.fab, { bottom: ins.bottom + 16 }, pressed && { backgroundColor: '#B3DEF5' }]} accessibilityLabel="Compose">
        <Icon name="edit" size={24} color={T.chipInk} />
        <Text style={st.fabT}>Compose</Text>
      </Pressable>
    </View>
  );
}

// ---------- conversation
function AttChip({ a, k }) {
  const { openAttachment } = useMail();
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const kb = a.size ? (a.size >= 1048576 ? (a.size / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(a.size / 1024)) + ' KB') : '';
  const go = async () => {
    if (busy) return;
    setBusy(true); setMsg('Starting…');
    try {
      const r = await openAttachment(a, setMsg, k);
      setMsg('');
      if (await Sharing.isAvailableAsync()) await Sharing.shareAsync(r.uri, { mimeType: r.mime || undefined, dialogTitle: r.name });
      else Alert.alert('Saved', r.name + ' was downloaded.');
    } catch (e) { setMsg(String(e.message || e).slice(0, 90)); setTimeout(() => setMsg(''), 6000); }
    finally { setBusy(false); }
  };
  return (
    <Pressable onPress={press(go)} style={({ pressed }) => [st.attChip, pressed && { backgroundColor: '#E8EDF5' }]}>
      <Icon name={/^image\//.test(a.mime || '') ? 'image' : /pdf/.test(a.mime || '') ? 'picture-as-pdf' : 'insert-drive-file'} size={22} color={T.sub} />
      <View style={{ flex: 1 }}>
        <Text style={{ color: T.ink, fontSize: 14 }} numberOfLines={1}>{a.name}</Text>
        <Text style={{ color: msg ? T.tint : T.faint, fontSize: 12, marginTop: 1 }} numberOfLines={1}>{msg || kb || 'Tap to open'}</Text>
      </View>
      {busy ? <ActivityIndicator size="small" /> : <Icon name="file-download" size={22} color={T.sub} />}
    </Pressable>
  );
}

const Linked = ({ text, style }) => (
  <Text selectable style={style}>{String(text).split(/(https?:\/\/[^\s<>()"]+)/g).map((p, i) => (i % 2 ? <Text key={i} style={{ color: T.tint }} onPress={() => Linking.openURL(p).catch(() => {})}>{p}</Text> : p))}</Text>
);

function Message({ m, open, toggle, me, onReply, onMore, pending }) {
  const [det, setDet] = useState(false);
  const [quoted, setQuoted] = useState(false);
  const mine = (m.labels || []).includes('SENT');
  const [fresh, older] = splitQuote(m.text);
  const toNames = validEmails(m.to).map((a) => (parseAddr(a).email.toLowerCase() === me ? 'me' : senderName(a).split('@')[0]));
  const toLine = toNames.length ? `to ${toNames.slice(0, 2).join(', ')}${toNames.length > 2 ? ` +${toNames.length - 2}` : ''}` : 'to me';
  return (
    <View style={st.msg}>
      <Pressable onPress={toggle} style={{ flexDirection: 'row', alignItems: 'center' }}>
        <Avatar who={m.from} />
        <View style={{ flex: 1, marginLeft: 14 }}>
          <View style={{ flexDirection: 'row', alignItems: 'baseline' }}>
            <Text style={[st.msgFrom, { flexShrink: 1 }]} numberOfLines={1}>{mine ? 'me' : senderName(m.from)}</Text>
            <Text style={st.msgDate}>{pending ? 'Sending…' : listDate(m.date)}</Text>
          </View>
          {open
            ? <Pressable onPress={() => setDet(!det)} hitSlop={6} style={{ flexDirection: 'row', alignItems: 'center' }}><Text style={st.msgTo} numberOfLines={1}>{toLine}</Text><Icon name={det ? 'expand-less' : 'expand-more'} size={16} color={T.faint} /></Pressable>
            : <Text style={st.msgTo} numberOfLines={1}>{m.snippet}</Text>}
        </View>
        {open && !pending && <IconBtn name="reply" size={21} onPress={onReply} label="Reply" />}
        {open && !pending && <IconBtn name="more-horiz" size={21} onPress={onMore} label="More" />}
      </Pressable>
      {open && (
        <View style={{ marginTop: 12 }}>
          {det && (
            <View style={st.details}>
              <Text style={st.detL}>from <Text style={st.detV}>{m.from}</Text></Text>
              <Text style={st.detL}>to <Text style={st.detV}>{m.to || 'me'}</Text></Text>
              {!!m.cc && <Text style={st.detL}>cc <Text style={st.detV}>{m.cc}</Text></Text>}
              <Text style={st.detL}>date <Text style={st.detV}>{fullDate(m.date)}</Text></Text>
            </View>
          )}
          {!!fresh ? <Linked text={fresh} style={st.body} /> : !(m.atts || []).length && <Text style={[st.body, { color: T.faint }]}>{m.snippet || 'This message has no text (it may be a picture or an invitation).'}</Text>}
          {!!older && (
            <Pressable onPress={press(() => setQuoted(!quoted))} hitSlop={8} style={st.dots} accessibilityLabel="Show quoted text"><Icon name="more-horiz" size={20} color={T.sub} /></Pressable>
          )}
          {!!older && quoted && <Linked text={older} style={[st.body, st.quoted]} />}
          {(m.atts || []).map((a, i) => <AttChip key={i} a={a} k={m.id + '-' + i} />)}
        </View>
      )}
    </View>
  );
}

function Skeleton({ sum }) {
  const pulse = useRef(new Animated.Value(0.45)).current;
  useEffect(() => {
    const a = Animated.loop(Animated.sequence([Animated.timing(pulse, { toValue: 1, duration: 700, easing: Easing.inOut(Easing.quad), useNativeDriver: true }), Animated.timing(pulse, { toValue: 0.45, duration: 700, easing: Easing.inOut(Easing.quad), useNativeDriver: true })]));
    a.start(); return () => a.stop();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const bar = (w, h = 12, mt = 10) => <Animated.View style={{ width: w, height: h, borderRadius: 6, backgroundColor: '#E3E3E3', marginTop: mt, opacity: pulse }} />;
  return (
    <View style={st.msg}>
      <View style={{ flexDirection: 'row', alignItems: 'center' }}>
        {sum ? <Avatar who={sum.from} /> : <Animated.View style={{ width: 40, height: 40, borderRadius: 20, backgroundColor: '#E3E3E3', opacity: pulse }} />}
        <View style={{ flex: 1, marginLeft: 14 }}>
          {sum ? <Text style={st.msgFrom} numberOfLines={1}>{senderName(sum.from)}</Text> : bar('40%', 14, 0)}
        </View>
      </View>
      {sum && !!sum.snippet ? <Text style={[st.body, { marginTop: 14, color: T.faint }]} numberOfLines={3}>{sum.snippet}</Text> : null}
      {bar('92%', 12, 16)}{bar('86%')}{bar('64%')}
    </View>
  );
}

export function Conversation({ id, onBack, onCompose, wide, onGone }) {
  const { list, loadThread, act, status, outbox, peekThread } = useMail();
  const ins = useSafeAreaInsets();
  const sum = list.find((t) => t.id === id);
  const [d, setD] = useState(() => peekThread(id));
  const [loading, setLoading] = useState(!d);
  const [openIds, setOpenIds] = useState({});
  const opened = useRef(null);
  const show = (t) => {
    if (!t || !t.msgs || !t.msgs.length) return;
    setD(t); setLoading(false);
    const last = t.msgs[t.msgs.length - 1].id;
    if (opened.current !== last) { opened.current = last; setOpenIds((o) => ({ ...o, [last]: true })); }
  };
  useEffect(() => {
    const s = { aborted: false };
    show(peekThread(id));
    loadThread(id, { signal: s, onData: (t) => { if (!s.aborted) show(t); } }).then((t) => { if (s.aborted) return; show(t); setLoading(false); });
    return () => { s.aborted = true; };
  }, [id, sum && (sum.c || sum.h)]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (sum && sum.unread) act.markRead(id, true); }, [id]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!sum && !d) return <View style={{ flex: 1, backgroundColor: T.bg }} />;
  const msgs = (d && d.msgs) || [];
  const flat = (x) => String(x || '').replace(/\s+/g, '').slice(0, 60);
  // my just-sent replies, until the server's copy of the conversation has them
  const waiting = outbox.filter((o) => o.th === id && Date.now() - o.msg.date < 600000 && !msgs.some((m) => (m.labels || []).includes('SENT') && flat(m.text).startsWith(flat(o.msg.text)) && (m.date || 0) > o.msg.date - 180000));
  const me = ((status && status.account) || '').toLowerCase();
  const star = sum && (sum.flags || []).includes('star');
  const inInbox = sum && (sum.flags || []).includes('inbox');
  const replyTo = (all) => {
    const last = [...msgs].reverse().find((m) => !(m.labels || []).includes('SENT')) || msgs[msgs.length - 1];
    if (!last) return;
    const lastAny = msgs[msgs.length - 1];
    const to = [last.from];
    const cc = [];
    if (all) [...validEmails(last.to), ...validEmails(last.cc)].forEach((a) => { if (parseAddr(a).email.toLowerCase() !== me && !to.some((x) => parseAddr(x).email === parseAddr(a).email)) cc.push(a); });
    onCompose({ to: to.join(', '), cc: cc.join(', '), subject: rePrefix(d.subject), body: quoteFor(lastAny), threadId: id, inReplyTo: lastAny.msgid, references: lastAny.refs });
  };
  const fwd = () => { const m = msgs[msgs.length - 1]; if (m) onCompose({ subject: fwdPrefix(d.subject), body: `\n\n---------- Forwarded message ----------\nFrom: ${m.from}\nDate: ${fullDate(m.date)}\nSubject: ${m.subject}\nTo: ${m.to}\n\n${m.text}` }); };
  const confirmTrash = () => Alert.alert('Move to Trash?', 'This conversation will be moved to Trash in Gmail.', [{ text: 'Cancel', style: 'cancel' }, { text: 'Move to Trash', style: 'destructive', onPress: () => { act.trash(id); onGone(); } }]);
  const more = () => Alert.alert('', undefined, [
    { text: 'Reply all', onPress: () => replyTo(true) }, { text: 'Forward', onPress: fwd },
    { text: 'Report spam', style: 'destructive', onPress: () => Alert.alert('Report this conversation as spam?', 'It will be moved to Spam in Gmail.', [{ text: 'Cancel', style: 'cancel' }, { text: 'Report spam', style: 'destructive', onPress: () => { act.spam(id); onGone(); } }]) },
    { text: 'Mark as unread', onPress: () => { act.markRead(id, false); onGone(); } }, { text: 'Cancel', style: 'cancel' },
  ]);
  return (
    <View style={{ flex: 1, backgroundColor: T.bg }}>
      <View style={[st.convBar, { paddingTop: topPad(ins) - 2 }]}>
        {!wide ? <IconBtn name="arrow-back" onPress={onBack} label="Back" /> : <View style={{ width: 8 }} />}
        <View style={{ flex: 1 }} />
        <IconBtn name="archive" onPress={() => { act.archive(id); onGone(); }} label="Archive" />
        <IconBtn name="delete-outline" onPress={confirmTrash} label="Delete" />
        <IconBtn name="mark-email-unread" onPress={() => { act.markRead(id, false); onGone(); }} label="Mark as unread" />
        <IconBtn name="more-vert" onPress={more} label="More" />
      </View>
      <ScrollView contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: ins.bottom + 40 }}>
        <View style={{ flexDirection: 'row', alignItems: 'flex-start', marginTop: 8 }}>
          <Text style={st.convTitle}>{(d && d.subject) || (sum && sum.subject)}</Text>
          <IconBtn name={star ? 'star' : 'star-border'} color={star ? T.star : T.outline} onPress={() => act.star(id, !star)} label="Star" />
        </View>
        {inInbox && <View style={st.chipRow}><View style={st.chipLbl}><Text style={st.chipLblT}>Inbox</Text></View></View>}
        {loading && !msgs.length && <Skeleton sum={sum} />}
        {!loading && !msgs.length && <Text style={st.empty}>This conversation isn’t available yet. Pull down in the list to refresh, or try again in a moment.</Text>}
        {msgs.map((m) => <Message key={m.id} m={m} me={me} open={!!openIds[m.id]} toggle={() => setOpenIds((o) => ({ ...o, [m.id]: !o[m.id] }))} onReply={() => replyTo(false)} onMore={more} />)}
        {waiting.map((o) => <Message key={o.msg.id} m={o.msg} me={me} open pending toggle={() => {}} />)}
        {!!msgs.length && (
          <View style={st.replyRow}>
            <Pressable onPress={press(() => replyTo(false))} style={({ pressed }) => [st.outBtn, pressed && { backgroundColor: '#0000000F' }]}><Icon name="reply" size={18} color={T.sub} /><Text style={st.outBtnT}>Reply</Text></Pressable>
            <Pressable onPress={press(() => replyTo(true))} style={({ pressed }) => [st.outBtn, pressed && { backgroundColor: '#0000000F' }]}><Icon name="reply-all" size={18} color={T.sub} /><Text style={st.outBtnT}>Reply all</Text></Pressable>
            <Pressable onPress={press(fwd)} style={({ pressed }) => [st.outBtn, pressed && { backgroundColor: '#0000000F' }]}><Icon name="forward" size={18} color={T.sub} /><Text style={st.outBtnT}>Forward</Text></Pressable>
          </View>
        )}
      </ScrollView>
    </View>
  );
}

// ---------- "Undo" bar after archive / delete (the request is only sent when it times out)
export function UndoBar() {
  const { undo, undoLast } = useMail();
  const ins = useSafeAreaInsets();
  const a = useRef(new Animated.Value(0)).current;
  const last = useRef(undo); if (undo) last.current = undo;
  useEffect(() => { Animated.timing(a, { toValue: undo ? 1 : 0, duration: 180, useNativeDriver: false }).start(); }, [!!undo]); // eslint-disable-line react-hooks/exhaustive-deps
  const u = undo || last.current;
  if (!u) return null;
  return (
    <Animated.View pointerEvents={undo ? 'auto' : 'none'} style={[st.undo, { bottom: ins.bottom + 84, opacity: a, transform: [{ translateY: a.interpolate({ inputRange: [0, 1], outputRange: [20, 0] }) }] }]}>
      <Text style={{ color: '#E3E3E3', fontSize: 14, flex: 1 }}>{u.label}</Text>
      <Pressable onPress={press(undoLast)} hitSlop={10}><Text style={{ color: '#A8C7FA', fontSize: 14, fontWeight: '700' }}>Undo</Text></Pressable>
    </Animated.View>
  );
}

// ---------- "Sending…" banner: hovers at the top of the screen until Gmail has sent the message; the app underneath stays usable
export function SendBanner() {
  const { sends, clearSend, online } = useMail();
  const ins = useSafeAreaInsets();
  const slide = useRef(new Animated.Value(0)).current;   // 0 hidden, 1 shown
  const spin = useRef(new Animated.Value(0)).current;
  const bar = useRef(new Animated.Value(0)).current;
  const check = useRef(new Animated.Value(0)).current;
  const ring = useRef(new Animated.Value(0)).current;
  const active = sends.filter((s) => s.status === 'sending' || s.status === 'queued');
  const failed = sends.filter((s) => s.status === 'failed');
  const done = sends.filter((s) => s.status === 'sent');
  const phase = active.length ? 'sending' : failed.length ? 'failed' : done.length ? 'sent' : null;
  const shown = useRef(null);
  if (phase) shown.current = { phase, active, failed, done };
  const [vis, setVis] = useState(false);
  useEffect(() => {
    if (phase) { setVis(true); Animated.spring(slide, { toValue: 1, useNativeDriver: true, friction: 9, tension: 70 }).start(); }
    else Animated.timing(slide, { toValue: 0, duration: 240, easing: Easing.in(Easing.cubic), useNativeDriver: true }).start(({ finished }) => finished && setVis(false));
  }, [!!phase]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (phase !== 'sending') return undefined;
    const a = Animated.loop(Animated.timing(spin, { toValue: 1, duration: 900, easing: Easing.linear, useNativeDriver: true }));
    const b = Animated.loop(Animated.timing(bar, { toValue: 1, duration: 1300, easing: Easing.inOut(Easing.quad), useNativeDriver: true }));
    a.start(); b.start();
    return () => { a.stop(); b.stop(); };
  }, [phase]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { // finished results stay a moment, then leave
    if (phase === 'sent') {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      check.setValue(0); ring.setValue(0);
      Animated.spring(check, { toValue: 1, friction: 3.5, tension: 170, useNativeDriver: true }).start();
      Animated.timing(ring, { toValue: 1, duration: 650, easing: Easing.out(Easing.quad), useNativeDriver: true }).start();
    }
    if (phase !== 'sent' && phase !== 'failed') return undefined;
    const ids = (phase === 'sent' ? done : failed).map((s) => s.id);
    const t = setTimeout(() => ids.forEach(clearSend), phase === 'failed' ? 4500 : 2800);
    return () => clearTimeout(t);
  }, [phase, done.length, failed.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const cur = shown.current;
  if (!vis || !cur) return null;
  const rot = spin.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] });
  const first = (cur.active[0] || cur.failed[0] || cur.done[0]) || {};
  const who = (first.to || first.bcc || '').split(',')[0].replace(/<.*>/, '').trim();
  const n = cur.active.length;
  const title = cur.phase === 'sending' ? (n > 1 ? `Sending ${n} messages…` : 'Sending…') : cur.phase === 'sent' ? 'Send done' : 'Couldn’t send message';
  const sub = cur.phase === 'sending' ? (cur.active.some((x) => x.uploading) ? 'Uploading attachment…' : !online ? 'Waiting for the server…' : n === 1 && who ? 'To ' + who : '') : cur.phase === 'failed' ? 'See the notice below to retry' : (who ? 'To ' + who : '');
  return (
    <View pointerEvents="none" style={[st.sbWrap, { top: ins.top + 8 }]}>
      <Animated.View style={[st.sb, cur.phase === 'sent' && { backgroundColor: '#1B5E36' }, { opacity: slide, transform: [{ translateY: slide.interpolate({ inputRange: [0, 1], outputRange: [-90, 0] }) }, { scale: slide.interpolate({ inputRange: [0, 1], outputRange: [0.92, 1] }) }] }]}>
        <View style={{ width: 34, alignItems: 'center' }}>
          {cur.phase === 'sending' ? <Animated.View style={{ transform: [{ rotate: rot }] }}><Icon name="autorenew" size={24} color="#A8C7FA" /></Animated.View>
            : cur.phase === 'sent' ? (<View style={{ width: 34, height: 34, alignItems: 'center', justifyContent: 'center' }}>
                <Animated.View style={{ position: 'absolute', width: 30, height: 30, borderRadius: 15, borderWidth: 2, borderColor: '#6DD58C', opacity: ring.interpolate({ inputRange: [0, 1], outputRange: [0.7, 0] }), transform: [{ scale: ring.interpolate({ inputRange: [0, 1], outputRange: [1, 2.2] }) }] }} />
                <Animated.View style={{ transform: [{ scale: check.interpolate({ inputRange: [0, 1], outputRange: [0.2, 1] }) }] }}><Icon name="check-circle" size={32} color="#8FE3AB" /></Animated.View>
              </View>)
              : <Icon name="error" size={26} color="#F2B8B5" />}
        </View>
        <View style={{ marginLeft: 12, flexShrink: 1 }}>
          <Text style={st.sbT}>{title}</Text>
          {!!sub && <Text style={st.sbS} numberOfLines={1}>{sub}</Text>}
        </View>
        {cur.phase === 'sending' && (
          <View style={st.sbTrack}><Animated.View style={[st.sbBar, { transform: [{ translateX: bar.interpolate({ inputRange: [0, 1], outputRange: [-120, 300] }) }] }]} /></View>
        )}
      </Animated.View>
    </View>
  );
}

// ---------- compose
export function Compose({ draft, onClose }) {
  const { act, contacts, suggestRemote, status } = useMail();
  const ins = useSafeAreaInsets();
  const [focus, setFocus] = useState('to');
  const [dirBusy, setDirBusy] = useState('');
  const [to, setTo] = useState(draft.to || '');
  const [cc, setCc] = useState(draft.cc || '');
  const [subject, setSubject] = useState(draft.subject || '');
  const [body, setBody] = useState(draft.body || '');
  const [more, setMore] = useState(!!draft.cc);
  const [bcc, setBcc] = useState('');
  const bodyRef = useRef(null);
  const [typed, setTyped] = useState(false);
  const [files, setFiles] = useState([]);
  const MAX = 8 * 1024 * 1024;
  const addFiles = async (picked) => {
    const out = [...files];
    for (const p of picked) {
      let size = p.size || 0;
      if (!size) { try { const i = await FS.getInfoAsync(p.uri); size = i.size || 0; } catch { /* unknown */ } }
      out.push({ ...p, size });
    }
    if (out.length > 6) return Alert.alert('Too many files', 'Attach up to 6 files per message.');
    if (out.reduce((n, x) => n + (x.size || 0), 0) > MAX) return Alert.alert('Too big', 'Attachments can be up to 8 MB in total.');
    setFiles(out);
  };
  const pickFiles = async () => { try { const r = await DocumentPicker.getDocumentAsync({ multiple: true, copyToCacheDirectory: true }); if (!r.canceled) await addFiles(r.assets.map((a) => ({ uri: a.uri, name: a.name, mime: a.mimeType || 'application/octet-stream', size: a.size || 0 }))); } catch (e) { Alert.alert('Could not open files', String(e.message || e)); } };
  const pickPhotos = async () => { try { const r = await ImagePicker.launchImageLibraryAsync({ allowsMultipleSelection: true, quality: 0.8, mediaTypes: ['images'] }); if (!r.canceled) await addFiles(r.assets.map((a, i) => ({ uri: a.uri, name: a.fileName || ('photo-' + Date.now() + '-' + i + '.jpg'), mime: a.mimeType || 'image/jpeg', size: a.fileSize || 0 }))); } catch (e) { Alert.alert('Could not open photos', String(e.message || e)); } };
  const attach = () => Alert.alert('Attach', undefined, [{ text: 'Photos', onPress: pickPhotos }, { text: 'Files', onPress: pickFiles }, { text: 'Cancel', style: 'cancel' }]);
  const field = focus === 'bcc' ? bcc : focus === 'cc' ? cc : to;
  const token = lastToken(field);
  const taken = [...validEmails(to), ...validEmails(cc), ...validEmails(bcc)];
  const all = useMemo(() => matchContacts(contacts, token, 5000, taken), [contacts, token, to, cc, bcc]); // eslint-disable-line react-hooks/exhaustive-deps
  const picks = all.slice(0, 6);
  const choose = (c) => {
    const entry = c.n ? `${c.n.replace(/[<>,"]/g, '')} <${c.e}>` : c.e;
    Haptics.selectionAsync().catch(() => {});
    (focus === 'bcc' ? setBcc : focus === 'cc' ? setCc : setTo)((v) => replaceLastToken(v, entry));
  };
  // everyone who matches what is typed, into Bcc (so replies are not sent to the whole list), at most 100 per message
  const addAll = () => {
    const group = all.slice(0, 100);
    setMore(true); setFocus('bcc');
    setBcc((v) => { const base = v.replace(/[,\s]+$/, ''); return (base ? base + ', ' : '') + group.map((c) => c.e).join(', ') + ', '; });
    setTo((v) => (lastToken(v) && focus === 'to' ? v.slice(0, v.lastIndexOf(',') + 1) : v));
    setCc((v) => (lastToken(v) && focus === 'cc' ? v.slice(0, v.lastIndexOf(',') + 1) : v));
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
  };
  const asked = useRef({});
  useEffect(() => {
    if (!typed || token.length < 3 || token.includes('@') || picks.length >= 3 || asked.current[token]) return undefined;
    const t = setTimeout(() => { asked.current[token] = 1; setDirBusy(token); suggestRemote(token).finally(() => setDirBusy((b) => (b === token ? '' : b))); }, 500);
    return () => clearTimeout(t);
  }, [token, typed]); // eslint-disable-line react-hooks/exhaustive-deps
  const askDirectory = async () => { const q = token; setDirBusy(q); try { await suggestRemote(q); } finally { setDirBusy(''); } };
  const send = () => {
    const tos = validEmails(to), ccs = validEmails(cc), bccs = validEmails(bcc);
    if (!tos.length && !bccs.length) return Alert.alert('Add a recipient', 'Type an email address in To.');
    if (tos.length + ccs.length + bccs.length > 100) return Alert.alert('Too many recipients', 'Send to at most 100 people per message (Gmail limits bulk mail).');
    const bad = [...tos, ...ccs, ...bccs].find((x) => !looksEmail(x));
    if (bad) return Alert.alert('Check the address', `“${bad}” doesn’t look like an email address.`);
    const go = () => { act.send({ to: tos.join(', '), cc: ccs.join(', '), bcc: bccs.join(', '), subject, body, threadId: draft.threadId, inReplyTo: draft.inReplyTo, references: draft.references, files }); Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {}); onClose(); };
    if (!subject.trim() && !draft.threadId) Alert.alert('Send without a subject?', undefined, [{ text: 'Cancel', style: 'cancel' }, { text: 'Send', onPress: go }]); else go();
  };
  const cancel = () => { if (!body.trim() && !to.trim() && !subject.trim()) return onClose(); Alert.alert('Discard this message?', undefined, [{ text: 'Keep editing', style: 'cancel' }, { text: 'Discard', style: 'destructive', onPress: onClose }]); };
  const rec = { keyboardType: 'email-address', autoCapitalize: 'none', autoCorrect: false, style: st.input };
  return (
    <Modal visible animationType="slide" presentationStyle="fullScreen" onRequestClose={cancel}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1, backgroundColor: T.bg }}>
        <View style={[st.compBar, { paddingTop: topPad(ins) }]}>
          <IconBtn name="arrow-back" onPress={cancel} label="Close" />
          <View style={{ flex: 1 }} />
          <IconBtn name="attach-file" onPress={attach} label="Attach" />
          <IconBtn name="send" color={T.tint} onPress={send} label="Send" />
        </View>
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingBottom: ins.bottom + 40 }}>
          <View style={st.field}><Text style={st.fieldL}>From</Text><Text style={[st.input, { color: T.ink }]} numberOfLines={1}>{(status && status.account) || 'me'}</Text></View>
          <View style={st.field}>
            <Text style={st.fieldL}>To</Text>
            <TextInput value={to} onChangeText={(v) => { setTyped(true); setTo(v); }} onFocus={() => setFocus('to')} autoFocus={!draft.to} {...rec} />
            <IconBtn name={more ? 'expand-less' : 'expand-more'} onPress={() => setMore(!more)} label="Show Cc and Bcc" />
          </View>
          {more && <View style={st.field}><Text style={st.fieldL}>Cc</Text><TextInput value={cc} onChangeText={(v) => { setTyped(true); setCc(v); }} onFocus={() => setFocus('cc')} {...rec} /></View>}
          {more && <View style={st.field}><Text style={st.fieldL}>Bcc</Text><TextInput value={bcc} onChangeText={(v) => { setTyped(true); setBcc(v); }} onFocus={() => setFocus('bcc')} {...rec} /></View>}
          {typed && token.length >= 1 && (
            <View style={st.picks}>
              {picks.map((c) => (
                <Pressable key={c.e} onPress={() => choose(c)} style={({ pressed }) => [st.pick, pressed && { backgroundColor: T.read }]}>
                  <Avatar who={c.n ? `${c.n} <${c.e}>` : c.e} size={36} />
                  <View style={{ flex: 1 }}>
                    <Text style={st.pickName} numberOfLines={1}>{c.n || c.e.split('@')[0]}</Text>
                    <Text style={st.pickMail} numberOfLines={1}>{c.e}</Text>
                  </View>
                </Pressable>
              ))}
              {token.length >= 2 && all.length >= 2 && (
                <Pressable onPress={addAll} style={st.pick}>
                  <Icon name="group-add" size={22} color={T.tint} style={{ width: 36, textAlign: 'center' }} />
                  <Text style={{ color: T.tint, fontSize: 14, flex: 1 }}>Add all {Math.min(all.length, 100)} matching “{token}” to Bcc{all.length > 100 ? ` (first 100 of ${all.length})` : ''}</Text>
                </Pressable>
              )}
              {token.length >= 2 && (
                <Pressable onPress={askDirectory} disabled={!!dirBusy} style={st.pick}>
                  {dirBusy === token ? <ActivityIndicator style={{ width: 36 }} /> : <Icon name="search" size={22} color={T.tint} style={{ width: 36, textAlign: 'center' }} />}
                  <Text style={{ color: T.tint, fontSize: 14, flex: 1 }}>
                    {dirBusy === token ? 'Searching the school directory…' : `${picks.length ? 'Search' : 'No match yet. Search'} the school directory for “${token}”`}
                  </Text>
                </Pressable>
              )}
            </View>
          )}
          <View style={st.field}><TextInput value={subject} onChangeText={setSubject} placeholder="Subject" placeholderTextColor={T.faint} style={[st.input, { fontSize: 17 }]} /></View>
          {files.length > 0 && (
            <View style={{ paddingHorizontal: 16, paddingBottom: 8 }}>
              {files.map((x, i) => (
                <View key={i} style={st.attChip}>
                  <Icon name="attach-file" size={20} color={T.sub} />
                  <Text style={{ flex: 1, color: T.ink, fontSize: 14 }} numberOfLines={1}>{x.name}</Text>
                  <Text style={{ color: T.faint, fontSize: 12 }}>{x.size >= 1048576 ? (x.size / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round((x.size || 0) / 1024)) + ' KB'}</Text>
                  <IconBtn name="close" size={20} onPress={() => setFiles(files.filter((_, j) => j !== i))} label="Remove" />
                </View>
              ))}
            </View>
          )}
          <TextInput ref={bodyRef} value={body} onChangeText={setBody} multiline autoFocus={!!draft.to} textAlignVertical="top" style={st.compBody} placeholder="Compose email" placeholderTextColor={T.faint} />
        </ScrollView>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const st = StyleSheet.create({
  // send banner
  undo: { position: 'absolute', left: 16, right: 16, flexDirection: 'row', alignItems: 'center', backgroundColor: T.dark, borderRadius: 12, paddingHorizontal: 16, paddingVertical: 14, zIndex: 40, elevation: 8, shadowColor: '#000', shadowOpacity: 0.25, shadowRadius: 10, shadowOffset: { width: 0, height: 3 } },
  sbWrap: { position: 'absolute', left: 0, right: 0, alignItems: 'center', zIndex: 100 },
  sb: { flexDirection: 'row', alignItems: 'center', minWidth: 240, maxWidth: 420, paddingVertical: 14, paddingLeft: 18, paddingRight: 24, borderRadius: 30, backgroundColor: T.dark, overflow: 'hidden', shadowColor: '#000', shadowOpacity: 0.3, shadowRadius: 18, shadowOffset: { width: 0, height: 6 }, elevation: 10 },
  sbT: { color: '#E3E3E3', fontSize: 15, fontWeight: '600' }, sbS: { color: '#9AA0A6', fontSize: 13, marginTop: 1 },
  sbTrack: { position: 'absolute', left: 0, right: 0, bottom: 0, height: 3, backgroundColor: '#ffffff1A', overflow: 'hidden' },
  sbBar: { width: 120, height: 3, backgroundColor: '#A8C7FA' },
  // drawer + sheet
  drawerWrap: { ...StyleSheet.absoluteFillObject, zIndex: 60, elevation: 60 },
  drawer: { position: 'absolute', left: 0, top: 0, bottom: 0, backgroundColor: '#F6F8FC', borderTopRightRadius: 16, borderBottomRightRadius: 16, overflow: 'hidden' },
  drawerPanel: { backgroundColor: '#F6F8FC', borderTopRightRadius: 16, borderBottomRightRadius: 16, overflow: 'hidden' },
  drawerHead: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 24, height: 64 },
  drawerLogo: { fontSize: 22, color: '#5F6368', fontWeight: '500' },
  drawerRow: { flexDirection: 'row', alignItems: 'center', height: 56, paddingLeft: 24, paddingRight: 24, marginRight: 12, borderTopRightRadius: 28, borderBottomRightRadius: 28 },
  drawerLabel: { flex: 1, fontSize: 15, color: T.ink, fontWeight: '500' }, drawerCount: { fontSize: 13, color: T.sub },
  sheetScrim: { flex: 1, backgroundColor: '#00000066', alignItems: 'center', justifyContent: 'flex-start', paddingTop: 70, paddingHorizontal: 16 },
  sheet: { width: '100%', maxWidth: 420, backgroundColor: '#EDF2FA', borderRadius: 28, padding: 20 },
  // banner
  banner: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 14, paddingVertical: 9 },
  bannerText: { flex: 1, fontSize: 13 }, bannerBtn: { color: T.tint, fontWeight: '600', fontSize: 14, marginRight: 8 },
  // list
  pill: { flexDirection: 'row', alignItems: 'center', backgroundColor: T.pill, borderRadius: 28, height: 52, paddingLeft: 4 },
  pillInput: { outlineWidth: 0, outlineStyle: 'none', flex: 1, fontSize: 17, color: T.ink, paddingVertical: 0, marginLeft: 2 },
  chipF: { flexDirection: 'row', alignItems: 'center', height: 34, paddingHorizontal: 14, borderRadius: 10, borderWidth: 1, borderColor: T.line, backgroundColor: T.bg },
  attChip: { flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: T.read, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, marginTop: 8, borderWidth: hair, borderColor: T.line },
  boxLabel: { fontSize: 12, color: T.sub, fontWeight: '500', paddingHorizontal: 16, paddingTop: 10, paddingBottom: 6 },
  setHead: { fontSize: 13, fontWeight: '700', color: T.tint, paddingHorizontal: 20, paddingTop: 22, paddingBottom: 4 },
  setLine: { height: hair, backgroundColor: T.line, marginTop: 10, marginLeft: 20 },
  swipeBg: { ...StyleSheet.absoluteFillObject, backgroundColor: '#1E8E3E', flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 24 },
  row: { flexDirection: 'row', paddingVertical: 11, paddingLeft: 16, paddingRight: 16 },
  from: { fontSize: 16, flexShrink: 1 }, cnt: { fontSize: 13, color: T.faint },
  when: { fontSize: 12, color: T.faint, marginLeft: 8 },
  subj: { fontSize: 14.5, marginTop: 1 }, snip: { fontSize: 14, color: T.faint, marginTop: 1 },
  empty: { color: T.sub, textAlign: 'center', fontSize: 15, lineHeight: 21 },
  fab: { position: 'absolute', right: 16, height: 56, borderRadius: 16, backgroundColor: T.chip, flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 20, shadowColor: '#000', shadowOpacity: 0.25, shadowRadius: 8, shadowOffset: { width: 0, height: 3 }, elevation: 6 },
  fabT: { fontSize: 15, fontWeight: '600', color: T.chipInk },
  // conversation
  convBar: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 4, minHeight: 56 },
  convTitle: { flex: 1, fontSize: 22, lineHeight: 29, color: T.ink, paddingTop: 8, paddingRight: 4 },
  chipRow: { flexDirection: 'row', marginTop: 2, marginBottom: 8 },
  chipLbl: { backgroundColor: '#EDEDED', borderRadius: 8, paddingHorizontal: 9, paddingVertical: 4 }, chipLblT: { fontSize: 12, color: T.sub },
  msg: { paddingVertical: 14, borderTopWidth: hair, borderTopColor: T.line },
  msgFrom: { fontSize: 15, fontWeight: '700', color: T.ink }, msgTo: { fontSize: 13, color: T.faint, marginTop: 1 }, msgDate: { fontSize: 12, color: T.faint, marginLeft: 8 },
  details: { backgroundColor: T.read, borderRadius: 12, padding: 12, marginBottom: 10, gap: 3 }, detL: { fontSize: 13, color: T.faint }, detV: { color: T.ink },
  body: { fontSize: 15, lineHeight: 22, color: T.text },
  dots: { alignSelf: 'flex-start', marginTop: 10, paddingHorizontal: 10, borderRadius: 10, backgroundColor: '#E8EAED' },
  quoted: { color: T.faint, marginTop: 10, paddingLeft: 10, borderLeftWidth: 2, borderLeftColor: T.line },
  att: { flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: T.read, borderRadius: 12, padding: 12, marginTop: 8, borderWidth: hair, borderColor: T.line },
  replyRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 14, paddingTop: 16, borderTopWidth: hair, borderTopColor: T.line },
  outBtn: { flexDirection: 'row', alignItems: 'center', gap: 8, height: 40, paddingHorizontal: 18, borderRadius: 20, borderWidth: 1, borderColor: T.outline },
  outBtnT: { fontSize: 14, fontWeight: '500', color: T.sub },
  // compose
  compBar: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 4, paddingBottom: 4 },
  field: { flexDirection: 'row', alignItems: 'center', paddingLeft: 16, paddingRight: 4, minHeight: 52, borderBottomWidth: hair, borderBottomColor: T.line },
  fieldL: { width: 52, color: T.faint, fontSize: 15 }, input: { outlineWidth: 0, outlineStyle: 'none', flex: 1, fontSize: 16, color: T.text, paddingVertical: 12 },
  picks: { borderBottomWidth: hair, borderBottomColor: T.line, backgroundColor: T.bg },
  pick: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 8 },
  pickName: { fontSize: 15, color: T.ink, fontWeight: '500' }, pickMail: { fontSize: 13, color: T.faint },
  compBody: { outlineWidth: 0, outlineStyle: 'none', fontSize: 16, color: T.text, minHeight: 320, padding: 16, lineHeight: 23 },
});
