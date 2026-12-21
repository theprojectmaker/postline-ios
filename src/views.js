// Mail screens, laid out like the Gmail app: search pill + drawer, thread list with profile pictures, conversation, Files and People.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Animated, Easing, FlatList, Linking, Modal, PanResponder, Platform, Pressable, RefreshControl, ScrollView, StyleSheet, Switch, Text, TextInput, View, useWindowDimensions } from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as Haptics from 'expo-haptics';
import { T, hair, UI_REV } from './theme';
import { fullDate, fwdPrefix, listDate, parseAddr, splitQuote, quoteFor, rePrefix, senderName, validEmails } from './util';
import { useMail } from './store';
import { Avatar, FileRow, Icon, IconBtn, Pop, fileLook, press } from './ui';
import { Glass } from './glass';
import { HtmlBody } from './html';
import { hasQuote } from './htmldoc';

const has = (f) => (t) => (t.flags || []).includes(f);
export const BOXES = [
  { key: 'inbox', name: 'Inbox', icon: 'inbox', test: has('inbox') },
  { key: 'unread', name: 'Unread', icon: 'mark-email-unread', test: (t) => t.unread && has('inbox')(t) },
  { key: 'star', name: 'Starred', icon: 'star-border', test: has('star') },
  { key: 'sent', name: 'Sent', icon: 'send', test: has('sent') },
  { key: 'drafts', name: 'Drafts', icon: 'insert-drive-file', test: () => false },
  { key: 'all', name: 'All mail', icon: 'mail-outline', test: () => true },
  { key: 'files', name: 'Files', icon: 'attach-file' },
  { key: 'people', name: 'People', icon: 'people-outline' },
];
export const TABS = [['inbox', 'Mail', 'mail'], ['star', 'Starred', 'star'], ['sent', 'Sent', 'send'], ['files', 'Files', 'folder'], ['people', 'People', 'people']];
export const BAR = 62; // height of the glass tab bar
const barBottom = (ins) => Math.max(ins.bottom - 8, 10);
export const aboveBar = (ins) => barBottom(ins) + BAR + 12;
const topPad = (ins) => (ins.top > 30 ? ins.top - 12 : ins.top) + 6; // status bar is hidden: use the space, but stay clear of the camera island
const connText = (cfg, online, status) => (!cfg ? 'No iCloud key in this build' : online ? 'Connected through iCloud' : status ? 'The Postline server is offline' : 'Waiting for the bridge');
// ---------- status banner (connection problems, failed sends)
export function Banner() {
  const { net, online, failed, status, dismissFailed, retryFailed, cfg, pushOff } = useMail();
  const ins = useSafeAreaInsets();
  const rows = [];
  if (status && status.needsSignIn) rows.push({ k: 'signin', c: T.red, t: 'The server lost its Gmail login, so mail is paused until it is signed in again.' });
  if (pushOff) rows.push({ k: 'push', c: T.amber, t: 'Notifications are turned off for this app on this device.', open: true });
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
          {r.open && <Pressable onPress={() => Linking.openSettings().catch(() => {})} hitSlop={8}><Text style={st.bannerBtn}>Turn on</Text></Pressable>}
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
  const { list, status, online, cfg, act, drafts } = useMail();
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
              const sel = box === b.key, n = b.key === 'inbox' ? unread : b.key === 'drafts' ? drafts.length : 0;
              return (
                <Pressable key={b.key} onPress={press(() => { setBox(b.key); onClose(); })} accessibilityRole="button" style={({ pressed }) => [st.drawerRow, sel && { backgroundColor: T.tintSoft }, pressed && !sel && { backgroundColor: '#0000000F' }]}>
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
  const { status, online, cfg, refresh, act, prefs, setPref } = useMail();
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
          <Text style={st.setHead}>Sending</Text>
          <SRow icon="undo" title="Undo send" sub="Shows Undo for a few seconds after you tap send" right={<Switch value={prefs.undo !== false} onValueChange={(v) => setPref('undo', v)} trackColor={{ true: T.tint }} accessibilityLabel="Undo send" />} />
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

function Row({ t, selected, onOpen, selecting, picked, onPick, fresh }) {
  const { act, peekThread } = useMail();
  const star = has('star')(t);
  const sentBox = has('sent')(t) && !has('inbox')(t);
  const u = !!t.unread;
  const stub = String(t.id).startsWith('local-'); // a message Gmail just confirmed; the real copy replaces it in a moment
  const inn = useRef(new Animated.Value(fresh ? 0 : 1)).current;
  useEffect(() => { if (fresh) Animated.timing(inn, { toValue: 1, duration: 320, easing: Easing.out(Easing.cubic), useNativeDriver: true }).start(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const files = useMemo(() => { if (!t.att) return []; const d = peekThread(t.id); return d ? d.msgs.flatMap((m) => m.atts || []) : []; }, [t]); // eslint-disable-line react-hooks/exhaustive-deps
  const bg = picked || selected ? T.tintSoft : T.bg;
  const pick = () => { if (!stub) { Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {}); onPick(t.id); } };
  return (
    <Animated.View style={{ opacity: inn, transform: [{ translateY: inn.interpolate({ inputRange: [0, 1], outputRange: [-18, 0] }) }] }}>
    <SwipeRow bg={bg} onArchive={() => { if (!stub && !selecting) act.archive(t.id); }}>
    <Pressable onPress={press(() => { if (stub) return; if (selecting) onPick(t.id); else onOpen(t.id); })} onLongPress={pick} delayLongPress={350} style={({ pressed }) => [st.row, { backgroundColor: bg }, pressed && !selected && !picked && { backgroundColor: '#EEF2F9' }]}>
      <Pressable onPress={pick} hitSlop={6} accessibilityLabel={picked ? 'Unselect' : 'Select'}>
        {picked ? <View style={st.tick}><Icon name="check" size={22} color="#fff" /></View> : <Avatar who={t.from} />}
      </Pressable>
      <View style={{ flex: 1, marginLeft: 14 }}>
        <View style={{ flexDirection: 'row', alignItems: 'baseline' }}>
          <Text numberOfLines={1} style={[st.from, u ? st.bold : { color: T.sub }]}>{t.who && t.n > 1 ? t.who : (sentBox ? 'To: ' : '') + senderName(t.from)}</Text>
          {t.n > 1 && <Text style={st.cnt}> {t.n}</Text>}
          <View style={{ flex: 1 }} />
          <Text style={[st.when, u && { color: T.tint, fontWeight: '700' }]}>{listDate(t.date)}</Text>
        </View>
        <View style={{ flexDirection: 'row', alignItems: 'flex-start' }}>
          <View style={{ flex: 1 }}>
            <Text numberOfLines={1} style={[st.subj, u ? st.bold : { color: T.sub }]}>{t.subject}</Text>
            <Text numberOfLines={1} style={st.snip}>{t.snippet}</Text>
          </View>
          <Pressable onPress={press(() => { if (!stub) act.star(t.id, !star); })} hitSlop={10} accessibilityLabel={star ? 'Remove star' : 'Star'} style={{ marginLeft: 8, marginTop: 4 }}>
            <Icon name={star ? 'star' : 'star-border'} size={22} color={star ? T.star : T.outline} />
          </Pressable>
        </View>
        {!!t.att && (
          <View style={{ flexDirection: 'row', gap: 6, marginTop: 7 }}>
            {(files.length ? files.slice(0, 2) : [{ name: 'Attachment' }]).map((a, i) => { const [ic, col] = files.length ? fileLook(a) : ['attach-file', T.faint]; return <View key={i} style={st.fchip}><Icon name={ic} size={15} color={col} /><Text numberOfLines={1} style={st.fchipT}>{a.name}</Text></View>; })}
            {files.length > 2 && <View style={st.fchip}><Text style={st.fchipT}>+{files.length - 2}</Text></View>}
          </View>
        )}
      </View>
    </Pressable>
    </SwipeRow>
    </Animated.View>
  );
}

// the top of every list: content scrolls under it and fades out
function Top({ ins, onH, children }) {
  return (
    <View pointerEvents="box-none" onLayout={(e) => onH(e.nativeEvent.layout.height)} style={st.top}>
      <LinearGradient pointerEvents="none" colors={['#FFFFFF', '#FFFFFFF2', '#FFFFFF00']} locations={[0, 0.7, 1]} style={StyleSheet.absoluteFill} />
      <View style={{ paddingTop: topPad(ins), paddingHorizontal: 12, paddingBottom: 10 }}>{children}</View>
    </View>
  );
}
const Chips = ({ items, value, set }) => (
  <ScrollView horizontal keyboardShouldPersistTaps="always" showsHorizontalScrollIndicator={false} style={{ marginTop: 10 }} contentContainerStyle={{ gap: 8, paddingRight: 8 }}>
    {items.map(([k, label]) => (
      <Pressable key={k} onPress={press(() => set(value === k ? null : k))} style={[st.chipF, value === k && { backgroundColor: T.tintSoft, borderColor: T.tintSoft }]}>
        {value === k && <Icon name="check" size={16} color={T.chipInk} style={{ marginRight: 4 }} />}
        <Text style={{ fontSize: 14, color: value === k ? T.chipInk : T.sub }}>{label}</Text>
      </Pressable>
    ))}
  </ScrollView>
);
function SearchPill({ q, setQ, placeholder, onMenu, onAvatar, ...input }) {
  const { status } = useMail();
  return (
    <Glass style={st.pill}>
      <IconBtn name="menu" onPress={onMenu} label="Menu" />
      <TextInput value={q} onChangeText={setQ} placeholder={placeholder} placeholderTextColor={T.faint} returnKeyType="search" style={st.pillInput} autoCorrect={false} autoCapitalize="none" {...input} />
      {q ? <IconBtn name="close" onPress={() => setQ('')} label="Clear" /> : <Pressable onPress={press(onAvatar)} hitSlop={6} style={{ marginRight: 9 }} accessibilityLabel="Account"><Avatar who={(status && status.account) || 'P'} size={34} /></Pressable>}
    </Glass>
  );
}

// ---------- the glass tab bar
export function TabBar({ box, setBox }) {
  const { status, list } = useMail();
  const ins = useSafeAreaInsets();
  const unread = status ? status.unread : list.filter((t) => t.unread && has('inbox')(t)).length;
  return (
    <View pointerEvents="box-none" style={[st.tabW, { bottom: barBottom(ins) }]}>
      <Glass style={st.tabs} interactive>
        {TABS.map(([k, label, icon]) => {
          const on = box === k;
          return (
            <Pressable key={k} onPress={press(() => setBox(k))} accessibilityRole="tab" accessibilityState={{ selected: on }} accessibilityLabel={label} style={({ pressed }) => [st.tab, on && { backgroundColor: '#0B57D017' }, pressed && { transform: [{ scale: 0.95 }] }]}>
              <View>
                <Icon name={icon} size={24} color={on ? T.tint : T.sub} />
                {k === 'inbox' && unread > 0 && <View style={st.badge}><Text style={st.badgeT}>{unread > 99 ? '99+' : unread}</Text></View>}
              </View>
              <Text style={{ fontSize: 11, marginTop: 1, fontWeight: on ? '700' : '500', color: on ? T.tint : T.sub }}>{label}</Text>
            </Pressable>
          );
        })}
      </Glass>
    </View>
  );
}

// ---------- Files: every attachment of the saved mail
export function Files({ onMenu, onAvatar }) {
  const { list, peekThread, savedN } = useMail();
  const ins = useSafeAreaInsets();
  const [q, setQ] = useState(''); const [kind, setKind] = useState(null); const [h, setH] = useState(120);
  const all = useMemo(() => [...list].sort((a, b) => b.date - a.date).flatMap((t) => { const d = peekThread(t.id); return d ? [...d.msgs].reverse().flatMap((m) => (m.atts || []).map((a, i) => ({ key: m.id + '-' + i, a, who: (m.labels || []).includes('SENT') ? 'me' : senderName(m.from), date: m.date, subject: d.subject }))) : []; }), [list, savedN]); // eslint-disable-line react-hooks/exhaustive-deps
  const n = q.trim().toLowerCase();
  const data = all.filter((x) => (!kind || fileLook(x.a)[2] === kind) && (!n || (x.a.name + ' ' + x.who + ' ' + x.subject).toLowerCase().includes(n)));
  return (
    <View style={{ flex: 1, backgroundColor: T.bg }}>
      <FlatList data={data} keyExtractor={(x) => x.key} keyboardDismissMode="on-drag" contentContainerStyle={{ paddingTop: h, paddingBottom: aboveBar(ins) + 10 }}
        renderItem={({ item }) => <FileRow flat a={item.a} k={item.key} sub={item.who + ', ' + listDate(item.date)} />}
        ListEmptyComponent={<Text style={[st.empty, { padding: 40 }]}>{all.length ? 'No matches' : 'Files people send you will be listed here.'}</Text>} />
      <Top ins={ins} onH={setH}>
        <SearchPill q={q} setQ={setQ} placeholder="Search files" onMenu={onMenu} onAvatar={onAvatar} />
        <Chips items={[['pdf', 'PDFs'], ['pic', 'Pictures'], ['doc', 'Documents']]} value={kind} set={setKind} />
      </Top>
    </View>
  );
}

// ---------- People: the school directory; a tap starts a message
export function People({ onMenu, onAvatar, onCompose }) {
  const { contacts, suggestRemote } = useMail();
  const ins = useSafeAreaInsets();
  const [q, setQ] = useState(''); const [busy, setBusy] = useState(false); const [h, setH] = useState(120);
  const sorted = useMemo(() => { const key = new Map(contacts.map((c) => [c, (c.n || c.e).toLowerCase()])); return [...contacts].sort((a, b) => (key.get(a) < key.get(b) ? -1 : 1)); }, [contacts]);
  const often = useMemo(() => [...contacts].filter((c) => c.c > 2).sort((a, b) => b.c - a.c).slice(0, 12), [contacts]);
  const n = q.trim().toLowerCase();
  const data = useMemo(() => (n ? sorted.filter((c) => { const s0 = (c.n + ' ' + c.e).toLowerCase(); return n.split(/\s+/).every((w) => s0.includes(w)); }) : sorted), [sorted, n]);
  const write = (c) => onCompose({ to: c.n ? c.n.replace(/[<>,;"]/g, '') + ' <' + c.e + '>' : c.e });
  return (
    <View style={{ flex: 1, backgroundColor: T.bg }}>
      <FlatList data={data} keyExtractor={(c) => c.e} keyboardDismissMode="on-drag" keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingTop: h, paddingBottom: aboveBar(ins) + 10 }} initialNumToRender={14}
        ListHeaderComponent={!n ? (
          <View>
            {often.length > 0 && <Text style={st.boxLabel}>Most mailed</Text>}
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ paddingHorizontal: 10, paddingBottom: 6 }}>
              {often.map((c) => <Pressable key={c.e} onPress={press(() => write(c))} style={{ width: 78, alignItems: 'center', paddingVertical: 6 }}><Avatar who={c.n ? c.n + ' <' + c.e + '>' : c.e} size={54} /><Text numberOfLines={1} style={{ fontSize: 12, color: T.ink, marginTop: 6, paddingHorizontal: 4 }}>{(c.n || c.e).split(' ')[0].split('@')[0]}</Text></Pressable>)}
            </ScrollView>
            <Text style={st.boxLabel}>{contacts.length.toLocaleString()} people</Text>
          </View>) : null}
        renderItem={({ item: c }) => (
          <Pressable onPress={press(() => write(c))} accessibilityLabel={'Write to ' + (c.n || c.e)} style={({ pressed }) => [{ flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 16, paddingVertical: 9 }, pressed && { backgroundColor: '#EEF2F9' }]}>
            <Avatar who={c.n ? c.n + ' <' + c.e + '>' : c.e} />
            <View style={{ flex: 1 }}><Text numberOfLines={1} style={{ fontSize: 16, color: T.ink }}>{c.n || c.e.split('@')[0]}</Text><Text numberOfLines={1} style={{ fontSize: 13, color: T.faint }}>{c.e}</Text></View>
          </Pressable>)}
        ListEmptyComponent={<View style={{ padding: 30, alignItems: 'center', gap: 14 }}><Text style={st.empty}>{n ? 'Nobody by that name yet' : 'The directory has not arrived yet.'}</Text>
          {!!n && <Pressable disabled={busy} onPress={async () => { setBusy(true); try { await suggestRemote(n); } finally { setBusy(false); } }} style={st.outBtn}>{busy ? <ActivityIndicator size="small" /> : <Icon name="search" size={18} color={T.sub} />}<Text style={st.outBtnT}>Search the school directory</Text></Pressable>}</View>} />
      <Top ins={ins} onH={setH}><SearchPill q={q} setQ={setQ} placeholder="Search people" onMenu={onMenu} onAvatar={onAvatar} /></Top>
    </View>
  );
}

// ---------- Drafts (on this device)
function DraftRow({ d, onOpen }) {
  const { dropDraft } = useMail();
  const names = [...validEmails(d.to), ...validEmails(d.cc), ...validEmails(d.bcc)].map(senderName).join(', ');
  return (
    <Pressable onPress={press(() => onOpen({ ...d, draftId: d.id }))} style={({ pressed }) => [st.row, pressed && { backgroundColor: '#EEF2F9' }]}>
      <View style={[st.tick, { backgroundColor: T.fill }]}><Icon name="edit" size={20} color={T.sub} /></View>
      <View style={{ flex: 1, marginLeft: 14 }}>
        <View style={{ flexDirection: 'row', alignItems: 'baseline' }}><Text numberOfLines={1} style={[st.from, { flex: 1 }]}><Text style={{ color: T.red }}>Draft</Text>{names ? '  ' + names : ''}</Text><Text style={st.when}>{listDate(d.ts)}</Text></View>
        <Text numberOfLines={1} style={[st.subj, { color: T.sub }]}>{d.subject || '(no subject)'}</Text>
        <Text numberOfLines={1} style={st.snip}>{String(d.body || '').replace(/\s+/g, ' ').trim()}</Text>
      </View>
      <IconBtn name="delete-outline" size={22} onPress={() => Alert.alert('Delete this draft?', undefined, [{ text: 'Cancel', style: 'cancel' }, { text: 'Delete', style: 'destructive', onPress: () => dropDraft(d.id) }])} label="Delete draft" />
    </Pressable>
  );
}

export function ThreadList({ box, openId, onOpen, onMenu, onAvatar, onCompose, wide }) {
  const { list, refresh, net, search, cfg, drafts, act: A } = useMail();
  const ins = useSafeAreaInsets();
  const def = BOXES.find((b) => b.key === box && b.test) || BOXES[0];
  const [q, setQ] = useState('');
  const [searching, setSearching] = useState(false);
  const [filt, setFilt] = useState(null);   // 'unread' | 'att' | 'star' | null
  const [sel, setSel] = useState([]);       // ids picked with a long press or a tap on the picture
  const [remote, setRemote] = useState(null); // {q, items|null(loading)|err}
  const [h, setH] = useState(110);
  const [small, setSmall] = useState(false); // the Compose button shrinks while scrolling down
  const [away, setAway] = useState(0);       // messages that arrived while reading further down
  const abort = useRef(null), ref = useRef(null), y = useRef(0);
  const items = useMemo(() => {
    let base = list.filter(def.test);
    if (filt === 'unread') base = base.filter((t) => t.unread);
    else if (filt === 'att') base = base.filter((t) => t.att);
    else if (filt === 'star') base = base.filter(has('star'));
    const needle = q.trim().toLowerCase();
    return needle ? base.filter((t) => `${t.subject} ${t.from} ${t.snippet}`.toLowerCase().includes(needle)) : base;
  }, [list, def, q, filt]);
  // rows that arrive while the list is open slide in
  const known = useRef(null), fresh = useRef(new Set());
  if (list.length) { if (!known.current) known.current = new Set(list.map((t) => t.id)); else for (const t of list) if (!known.current.has(t.id)) { known.current.add(t.id); if (Date.now() - t.date < 900000) fresh.current.add(t.id); } }
  const newest = (items[0] || {}).id, seenTop = useRef(newest);
  useEffect(() => { if (newest && seenTop.current && newest !== seenTop.current && fresh.current.has(newest)) { Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {}); if (y.current > 160) setAway((n) => n + 1); } seenTop.current = newest; }, [newest]);
  const pick = (id) => setSel((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));
  const bulk = (fn) => { sel.forEach((id) => fn(id)); setSel([]); };
  const anyUnread = sel.some((id) => (list.find((t) => t.id === id) || {}).unread);
  const runRemote = async () => {
    const s0 = q.trim(); if (!s0) return;
    if (abort.current) abort.current.aborted = true;
    const sig = { aborted: false }; abort.current = sig;
    setRemote({ q: s0, items: null });
    try { const r = await search(s0, sig); if (!sig.aborted) setRemote({ q: s0, items: r || [], timeout: !r }); }
    catch (e) { if (!sig.aborted) setRemote({ q: s0, items: [], err: e.message }); }
  };
  useEffect(() => { if (!q.trim()) { if (abort.current) abort.current.aborted = true; setRemote(null); } }, [q]);
  useEffect(() => { setSel([]); setFilt(null); setAway(0); setSmall(false); y.current = 0; if (ref.current) ref.current.scrollToOffset({ offset: 0, animated: false }); }, [box]);
  const [refreshing, setRefreshing] = useState(false);
  const data = box === 'drafts' ? drafts : remote && remote.q === q.trim() && remote.items ? remote.items : items;
  const scrolled = (e) => { const v = e.nativeEvent.contentOffset.y, d = v - y.current; if (Math.abs(d) < 8) return; y.current = v; setSmall(v > 60 && d > 0); if (v < 60) setAway(0); };
  return (
    <View style={{ flex: 1, backgroundColor: T.bg }}>
      <FlatList
        ref={ref} data={data} keyExtractor={(t) => t.id} keyboardDismissMode="on-drag" onScroll={scrolled} scrollEventThrottle={32}
        extraData={[sel, openId]} renderItem={({ item }) => (box === 'drafts' ? <DraftRow d={item} onOpen={onCompose} /> : <Row t={item} fresh={fresh.current.has(item.id)} selected={wide && openId === item.id} onOpen={onOpen} selecting={sel.length > 0} picked={sel.includes(item.id)} onPick={pick} />)}
        refreshControl={<RefreshControl refreshing={refreshing} progressViewOffset={h} onRefresh={async () => { setRefreshing(true); A.syncNow(); await refresh(); setRefreshing(false); }} />}
        ListHeaderComponent={<Text style={st.boxLabel}>{def.key === 'inbox' ? 'Primary' : def.name}</Text>}
        ListEmptyComponent={<View style={{ padding: 40, alignItems: 'center' }}>
          {!cfg ? <Text style={st.empty}>This build has no iCloud key.</Text>
            : box === 'drafts' ? <Text style={st.empty}>Messages you start and don’t send are kept here, on this device.</Text>
            : net.busy && !list.length ? <ActivityIndicator /> : <Text style={st.empty}>{q ? 'No matches' : box === 'unread' ? 'You’re all caught up' : list.length ? `Nothing in ${def.name}` : 'Your mail will appear here once the server has synced.'}</Text>}
        </View>}
        contentContainerStyle={{ paddingTop: h, paddingBottom: aboveBar(ins) + 80 }}
      />
      <Top ins={ins} onH={setH}>
        {sel.length > 0 ? (
          <Glass style={st.pill} tint={T.tintSoft}>
            <IconBtn name="close" onPress={() => setSel([])} label="Cancel selection" />
            <Text style={{ flex: 1, fontSize: 18, color: T.chipInk, fontWeight: '500', marginLeft: 4 }}>{sel.length}</Text>
            <IconBtn name="archive" onPress={() => bulk((id) => A.archiveNow(id))} label="Archive" />
            <IconBtn name="delete-outline" onPress={() => bulk((id) => A.trashNow(id))} label="Delete" />
            <IconBtn name={anyUnread ? 'drafts' : 'mark-email-unread'} onPress={() => bulk((id) => A.markRead(id, anyUnread))} label={anyUnread ? 'Mark as read' : 'Mark as unread'} />
          </Glass>
        ) : <SearchPill q={q} setQ={setQ} placeholder="Search in mail" onMenu={onMenu} onAvatar={onAvatar} onFocus={() => setSearching(true)} onBlur={() => setSearching(false)} onSubmitEditing={runRemote} />}
        {sel.length === 0 && box !== 'drafts' && (searching || !!q || !!filt) && <Chips items={[['unread', 'Unread'], ['att', 'Attachments'], ['star', 'Starred']]} value={filt} set={setFilt} />}
        {!!q.trim() && (
          <Pressable onPress={runRemote} style={{ paddingVertical: 10, paddingHorizontal: 8 }}>
            <Text style={{ color: T.tint, fontSize: 14 }}>
              {remote && remote.q === q.trim() ? (remote.items === null ? 'Searching all of Gmail…' : remote.err ? `Search failed: ${remote.err}` : remote.timeout ? 'No answer from the server. Tap to try again.' : `Gmail search: ${remote.items.length} result${remote.items.length === 1 ? '' : 's'}`) : 'Search all of Gmail for “' + q.trim() + '”'}
            </Text>
          </Pressable>
        )}
        {away > 0 && (
          <Pressable onPress={press(() => { setAway(0); if (ref.current) ref.current.scrollToOffset({ offset: 0, animated: true }); })} style={{ alignSelf: 'center', marginTop: 10 }}>
            <Glass style={st.newPill} tint={T.chip}><Icon name="arrow-upward" size={17} color={T.chipInk} /><Text style={{ color: T.chipInk, fontSize: 14, fontWeight: '600' }}>{away} new</Text></Glass>
          </Pressable>
        )}
      </Top>
      <Pressable onPress={press(() => onCompose())} accessibilityRole="button" accessibilityLabel="Compose" style={({ pressed }) => [st.fabW, { bottom: aboveBar(ins) }, pressed && { transform: [{ scale: 0.96 }] }]}>
        <Glass tint={T.chip} interactive style={[st.fab, small && { paddingHorizontal: 16 }]}>
          <Icon name="edit" size={24} color={T.chipInk} />
          {!small && <Text style={st.fabT}>Compose</Text>}
        </Glass>
      </Pressable>
    </View>
  );
}

// ---------- conversation
// ---------- conversation
const Linked = ({ text, style }) => (
  <Text selectable style={style}>{String(text).split(/(https?:\/\/[^\s<>()"]+)/g).map((p, i) => (i % 2 ? <Text key={i} style={{ color: T.tint }} onPress={() => Linking.openURL(p).catch(() => {})}>{p}</Text> : p))}</Text>
);

function Message({ m, open, toggle, me, onReply, onMore, pending, sent, images }) {
  const [det, setDet] = useState(false);
  const [quoted, setQuoted] = useState(false);
  const mine = (m.labels || []).includes('SENT');
  const [fresh, older] = splitQuote(m.text);
  const trail = m.html ? hasQuote(m) : !!older;
  const toNames = validEmails(m.to).map((a) => (parseAddr(a).email.toLowerCase() === me ? 'me' : senderName(a).split('@')[0]));
  const toLine = toNames.length ? `to ${toNames.slice(0, 2).join(', ')}${toNames.length > 2 ? ` +${toNames.length - 2}` : ''}` : 'to me';
  return (
    <View style={st.msg}>
      <Pressable onPress={toggle} style={{ flexDirection: 'row', alignItems: 'center' }}>
        <Avatar who={mine ? 'me' : m.from} />
        <View style={{ flex: 1, marginLeft: 14 }}>
          <View style={{ flexDirection: 'row', alignItems: 'baseline' }}>
            <Text style={[st.msgFrom, { flexShrink: 1 }]} numberOfLines={1}>{mine ? 'me' : senderName(m.from)}</Text>
            <Text style={st.msgDate}>{pending && !sent ? 'Sending…' : listDate(m.date)}</Text>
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
          {m.html ? <HtmlBody html={m.html} hideQuote={trail && !quoted} images={images} /> : !!fresh ? <Linked text={fresh} style={st.body} /> : !(m.atts || []).length && <Text style={[st.body, { color: T.faint }]}>{m.snippet || 'This message has no text (it may be a picture or an invitation).'}</Text>}
          {trail && (
            <Pressable onPress={press(() => setQuoted(!quoted))} hitSlop={8} style={st.dots} accessibilityLabel="Show quoted text"><Icon name="more-horiz" size={20} color={T.sub} /></Pressable>
          )}
          {!m.html && !!older && quoted && <Linked text={older} style={[st.body, st.quoted]} />}
          {(m.atts || []).map((a, i) => <FileRow key={i} a={a} k={m.id + '-' + i} />)}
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

export function Conversation({ id, onBack, onCompose, wide, onGone, replyNow, onReplied }) {
  const { list, loadThread, loadImages, act, status, outbox, peekThread } = useMail();
  const ins = useSafeAreaInsets();
  const sum = list.find((t) => t.id === id);
  const [d, setD] = useState(() => peekThread(id));
  const [loading, setLoading] = useState(!d);
  const [openIds, setOpenIds] = useState({});
  const opened = useRef(null);
  const [images, setImages] = useState(null);
  const [unfold, setUnfold] = useState(false);
  useEffect(() => { let on = true; if (d && d.img) loadImages(id, d).then((m) => { if (on && m) setImages(m); }); return () => { on = false; }; }, [id, d && d.img]); // eslint-disable-line react-hooks/exhaustive-deps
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
    const tidy = (a) => { const p = parseAddr(a); return p.email.includes('@') ? (p.name && p.name !== p.email ? p.name.replace(/[<>,;"]/g, ' ').replace(/\s+/g, ' ').trim() + ' <' + p.email + '>' : p.email) : a; };
    const mineLast = (last.labels || []).includes('SENT');
    const to = mineLast ? validEmails(last.to) : [tidy(last.from)];
    const cc = [];
    if (all) [...validEmails(last.to), ...validEmails(last.cc)].forEach((a) => { if (parseAddr(a).email.toLowerCase() !== me && !to.some((x) => parseAddr(x).email === parseAddr(a).email)) cc.push(a); });
    onCompose({ to: to.join(', '), cc: cc.join(', '), subject: rePrefix(d.subject), quote: quoteFor(lastAny), threadId: id, inReplyTo: lastAny.msgid, references: lastAny.refs });
  };
  useEffect(() => { if (replyNow && msgs.length) { onReplied(); replyTo(false); } }, [replyNow, msgs.length]); // eslint-disable-line react-hooks/exhaustive-deps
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
      <ScrollView contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: barBottom(ins) + 90 }}>
        <View style={{ flexDirection: 'row', alignItems: 'flex-start', marginTop: 8 }}>
          <Text style={st.convTitle}>{(d && d.subject) || (sum && sum.subject)}</Text>
          <IconBtn name={star ? 'star' : 'star-border'} color={star ? T.star : T.outline} onPress={() => act.star(id, !star)} label="Star" />
        </View>
        {inInbox && <View style={st.chipRow}><View style={st.chipLbl}><Text style={st.chipLblT}>Inbox</Text></View></View>}
        {loading && !msgs.length && <Skeleton sum={sum} />}
        {!loading && !msgs.length && <Text style={st.empty}>This conversation isn’t available yet. Pull down in the list to refresh, or try again in a moment.</Text>}
        {msgs.map((m, i) => (!unfold && msgs.length > 4 && i > 0 && i < msgs.length - 2 ? (i === 1 ? (
          <Pressable key="fold" onPress={press(() => setUnfold(true))} style={st.fold} accessibilityLabel={'Show ' + (msgs.length - 3) + ' more messages'}><View style={st.foldN}><Text style={{ color: T.sub, fontSize: 14, fontWeight: '500' }}>{msgs.length - 3}</Text></View><Text style={{ color: T.faint, fontSize: 14 }}>older messages</Text></Pressable>) : null) : <Message images={images} key={m.id} m={m} me={me} open={!!openIds[m.id]} toggle={() => setOpenIds((o) => ({ ...o, [m.id]: !o[m.id] }))} onReply={() => replyTo(false)} onMore={more} />))}
        {waiting.map((o) => <Message key={o.msg.id} m={o.msg} me={me} open pending sent={o.sent} toggle={() => {}} />)}
      </ScrollView>
      {!!msgs.length && (
        <View pointerEvents="box-none" style={[st.tabW, { bottom: barBottom(ins) }]}>
          <Glass style={st.replyBar} interactive>
            <Pressable onPress={press(() => replyTo(false))} style={({ pressed }) => [st.rb, pressed && st.rbOn]}><Icon name="reply" size={21} color={T.ink} /><Text style={st.rbT}>Reply</Text></Pressable>
            {validEmails(msgs[msgs.length - 1].to).length + validEmails(msgs[msgs.length - 1].cc).length > 1 && <Pressable onPress={press(() => replyTo(true))} style={({ pressed }) => [st.rb, pressed && st.rbOn]}><Icon name="reply-all" size={21} color={T.ink} /><Text style={st.rbT}>Reply all</Text></Pressable>}
            <Pressable onPress={press(fwd)} style={({ pressed }) => [st.rb, pressed && st.rbOn]}><Icon name="forward" size={21} color={T.ink} /><Text style={st.rbT}>Forward</Text></Pressable>
          </Glass>
        </View>
      )}
    </View>
  );
}

// ---------- the pop-up at the bottom: sending / sent / undo, archived / undo, draft saved
export function Pops({ notice, onReopen, onView, raised }) {
  const { sends, clearSend, online, undo, undoLast, act } = useMail();
  const ins = useSafeAreaInsets();
  const [, tick] = useState(0);
  const cur = sends[sends.length - 1];
  useEffect(() => { // what is over leaves after a moment; an undone message opens again
    for (const s0 of sends) if (s0.status === 'undone') { clearSend(s0.id); onReopen({ ...s0.draft, restored: true }); }
    if (!cur) return undefined;
    if (cur.status === 'sent') Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    if (cur.status !== 'sent' && cur.status !== 'failed') { const t = setTimeout(() => tick((n) => n + 1), Math.max(50, 3600 - (Date.now() - cur.at))); return () => clearTimeout(t); }
    const t = setTimeout(() => sends.filter((x) => x.status === 'sent' || x.status === 'failed').forEach((x) => clearSend(x.id)), cur.status === 'sent' ? 4000 : 6000);
    return () => clearTimeout(t);
  }, [cur && cur.id, cur && cur.status]); // eslint-disable-line react-hooks/exhaustive-deps
  const n = sends.filter((x) => x.status === 'sending' || x.status === 'queued').length;
  let show = null;
  if (cur && (cur.status === 'sending' || cur.status === 'queued')) {
    const can = cur.undo && (cur.uploading || !online || Date.now() - cur.at < 3500);
    show = { busy: true, text: n > 1 ? `Sending ${n} messages…` : 'Sending…', sub: cur.uploading ? 'Uploading the attachment' : !online ? 'Waiting for the server' : '', ...(can ? { btn: 'Undo', onBtn: () => act.undoSend(cur) } : {}) };
  } else if (cur && cur.status === 'undoing') show = { busy: true, text: 'Undoing…' };
  else if (cur && cur.status === 'sent') show = { icon: 'check-circle', color: T.green, text: cur.late ? 'Too late to undo, it was sent' : 'Sent', ...(cur.threadId ? {} : { btn: 'View', onBtn: () => { clearSend(cur.id); onView(); } }) };
  else if (cur && cur.status === 'failed') show = { icon: 'error', color: T.red, text: 'Not sent', sub: cur.err };
  else if (undo) show = { text: undo.label, btn: 'Undo', onBtn: undoLast };
  else if (notice) show = notice;
  return <Pop show={show} bottom={raised ? aboveBar(ins) : Math.max(ins.bottom, 12)} />;
}

const st = StyleSheet.create({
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
  pill: { flexDirection: 'row', alignItems: 'center', borderRadius: 27, height: 54, paddingLeft: 4 },
  pillInput: { outlineWidth: 0, outlineStyle: 'none', flex: 1, minWidth: 0, fontSize: 17, color: T.ink, paddingVertical: 0, marginLeft: 2 },
  chipF: { flexDirection: 'row', alignItems: 'center', height: 34, paddingHorizontal: 14, borderRadius: 10, borderWidth: 1, borderColor: T.line, backgroundColor: T.bg },
  boxLabel: { fontSize: 12, color: T.sub, fontWeight: '500', paddingHorizontal: 16, paddingTop: 10, paddingBottom: 6 },
  setHead: { fontSize: 13, fontWeight: '700', color: T.tint, paddingHorizontal: 20, paddingTop: 22, paddingBottom: 4 },
  setLine: { height: hair, backgroundColor: T.line, marginTop: 10, marginLeft: 20 },
  swipeBg: { ...StyleSheet.absoluteFillObject, backgroundColor: '#1E8E3E', flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 24 },
  row: { flexDirection: 'row', paddingVertical: 11, paddingLeft: 16, paddingRight: 16 }, bold: { fontWeight: '700', color: T.ink },
  tick: { width: 40, height: 40, borderRadius: 20, backgroundColor: T.tint, alignItems: 'center', justifyContent: 'center' },
  fchip: { flexDirection: 'row', alignItems: 'center', gap: 6, height: 30, maxWidth: 150, paddingHorizontal: 10, borderRadius: 15, borderWidth: 1, borderColor: '#C4C7C5' }, fchipT: { fontSize: 13, color: T.sub, flexShrink: 1 },
  top: { position: 'absolute', top: 0, left: 0, right: 0, zIndex: 10 },
  newPill: { flexDirection: 'row', alignItems: 'center', gap: 6, height: 36, paddingHorizontal: 16, borderRadius: 18 },
  tabW: { position: 'absolute', left: 14, right: 14, alignItems: 'center', zIndex: 20 },
  tabs: { flexDirection: 'row', alignItems: 'center', width: '100%', maxWidth: 460, height: BAR, borderRadius: BAR / 2, paddingHorizontal: 6 },
  tab: { flex: 1, height: BAR - 12, borderRadius: (BAR - 12) / 2, alignItems: 'center', justifyContent: 'center' },
  badge: { position: 'absolute', left: 14, top: -5, minWidth: 18, height: 18, borderRadius: 9, paddingHorizontal: 4, backgroundColor: '#B3261E', alignItems: 'center', justifyContent: 'center' }, badgeT: { color: '#fff', fontSize: 11, fontWeight: '700' },
  replyBar: { flexDirection: 'row', alignItems: 'center', height: 56, borderRadius: 28, paddingHorizontal: 6, maxWidth: 460 },
  rb: { flexDirection: 'row', alignItems: 'center', gap: 8, height: 44, paddingHorizontal: 16, borderRadius: 22 }, rbOn: { backgroundColor: '#0000000F' }, rbT: { fontSize: 15, fontWeight: '500', color: T.ink },
  fold: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 10, borderTopWidth: hair, borderTopColor: T.line }, foldN: { width: 40, height: 40, borderRadius: 20, borderWidth: 1, borderColor: '#C4C7C5', alignItems: 'center', justifyContent: 'center' },
  from: { fontSize: 16, flexShrink: 1 }, cnt: { fontSize: 13, color: T.faint },
  when: { fontSize: 12, color: T.faint, marginLeft: 8 },
  subj: { fontSize: 14.5, marginTop: 1 }, snip: { fontSize: 14, color: T.faint, marginTop: 1 },
  empty: { color: T.sub, textAlign: 'center', fontSize: 15, lineHeight: 21 },
  fabW: { position: 'absolute', right: 16, zIndex: 15 },
  fab: { height: 56, borderRadius: 28, flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 20 },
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
});
