// Postline — your Gmail, through the locked network, laid out like the Gmail app.
// iPad: list on the left, conversation on the right. iPhone: list, then the conversation. The menu (☰) opens the drawer.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BackHandler, PanResponder, Platform, StatusBar, View, Text, useWindowDimensions } from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import * as Updates from 'expo-updates';
import * as Notifications from 'expo-notifications';
import { AppState } from 'react-native';
import { MailProvider, useMail } from './src/store';
import { AccountSheet, Banner, Conversation, Drawer, Files, People, Pops, SettingsSheet, TabBar, ThreadList } from './src/views';
import { Compose } from './src/compose';
import { T, WIDE, LISTW, hair } from './src/theme';

// Swipe in from the left edge: opens the menu (back to the list when a conversation is open on a phone).
function EdgeSwipe({ onSwipe }) {
  const cb = useRef(onSwipe); cb.current = onSwipe;
  const pan = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onPanResponderRelease: (_, g) => { if (g.dx > 36 && Math.abs(g.dx) > Math.abs(g.dy)) cb.current(); },
  }), []);
  return <View {...pan.panHandlers} style={{ position: 'absolute', left: 0, top: 110, bottom: 0, width: 14, zIndex: 5 }} />;
}

function Shell() {
  const { width } = useWindowDimensions();
  const wide = width >= WIDE;
  const [box, setBox] = useState('inbox');
  const [openId, setOpenId] = useState(null);
  const [draft, setDraft] = useState(null);
  const [drawer, setDrawer] = useState(false);
  const [account, setAccount] = useState(false);
  const [settings, setSettings] = useState(false);
  const [replyNow, setReplyNow] = useState('');
  const [notice, setNotice] = useState(null);
  const { act, drafts } = useMail();
  const compose = useCallback((d) => setDraft({ ...(d || {}), k: Date.now() }), []);
  const say = (n) => setNotice({ ...n, k: Date.now() });
  useEffect(() => { if (!notice) return undefined; const t = setTimeout(() => setNotice(null), 4000); return () => clearTimeout(t); }, [notice]);
  const draftsRef = useRef(drafts); draftsRef.current = drafts;
  const closeCompose = (how, id) => {
    setDraft(null);
    if (how === 'saved') say({ icon: 'drafts', text: 'Draft saved', btn: 'Open', onBtn: () => { setNotice(null); const d = draftsRef.current.find((x) => x.id === id); if (d) compose({ ...d, draftId: d.id }); } });
    if (how === 'discarded') say({ icon: 'delete-outline', text: 'Draft discarded' });
  };
  // a mail notification: a tap opens the conversation; holding it offers Reply, Archive and Mark as read
  const actRef = useRef(act); actRef.current = act;
  useEffect(() => {
    if (Platform.OS === 'web') return undefined;
    Notifications.setNotificationCategoryAsync('mail', [
      { identifier: 'reply', buttonTitle: 'Reply', options: { opensAppToForeground: true } },
      { identifier: 'archive', buttonTitle: 'Archive', options: { opensAppToForeground: false } },
      { identifier: 'read', buttonTitle: 'Mark as read', options: { opensAppToForeground: false } },
    ]).catch(() => {});
    const open = (r) => {
      const d = r && r.notification && r.notification.request.content.data; if (!d || d.kind !== 'mail' || !d.id) return;
      Notifications.clearLastNotificationResponseAsync().catch(() => {});
      if (r.actionIdentifier === 'archive') { actRef.current.archiveNow(d.id); return; }
      if (r.actionIdentifier === 'read') { actRef.current.markRead(d.id, true); return; }
      setBox('inbox'); setOpenId(d.id); if (r.actionIdentifier === 'reply') setReplyNow(d.id);
    };
    Notifications.getLastNotificationResponseAsync().then(open).catch(() => {});
    const sub = Notifications.addNotificationResponseReceivedListener(open);
    return () => sub.remove();
  }, []);
  const pickBox = (k) => { setBox(k); setOpenId(null); };

  useEffect(() => { // Android back (harmless on iOS)
    const h = BackHandler.addEventListener('hardwareBackPress', () => { if (drawer) { setDrawer(false); return true; } if (openId) { setOpenId(null); return true; } return false; });
    return () => h.remove();
  }, [openId, drawer]);

  const nav = { onMenu: () => setDrawer(true), onAvatar: () => setAccount(true), onCompose: compose };
  const list = (
    <View style={{ flex: 1 }}>
      {box === 'files' ? <Files {...nav} /> : box === 'people' ? <People {...nav} /> : <ThreadList box={box} openId={openId} onOpen={setOpenId} wide={wide} {...nav} />}
      <TabBar box={box} setBox={pickBox} />
    </View>
  );
  const conv = openId ? <Conversation key={openId} id={openId} wide={wide} onBack={() => setOpenId(null)} onGone={() => setOpenId(null)} onCompose={compose} replyNow={replyNow === openId} onReplied={() => setReplyNow('')} />
    : <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: T.bg }}><MaterialCommunityIcons name="gmail" size={56} color="#DADCE0" /><Text style={{ color: T.faint, fontSize: 16, marginTop: 10 }}>No conversation selected</Text></View>;

  return (
    <View style={{ flex: 1, backgroundColor: T.bg }}>
      <StatusBar hidden />
      <Banner />
      {wide ? (
        <View style={{ flex: 1, flexDirection: 'row' }}>
          <View style={{ width: LISTW, borderRightWidth: hair, borderRightColor: T.line }}>{list}</View>
          <View style={{ flex: 1 }}>{conv}</View>
        </View>
      ) : openId ? conv : list}
      <EdgeSwipe onSwipe={() => { if (!wide && openId) setOpenId(null); else setDrawer(true); }} />
      <Drawer open={drawer} onClose={() => setDrawer(false)} box={box} setBox={pickBox} onSettings={() => setSettings(true)} />
      <SettingsSheet open={settings} onClose={() => setSettings(false)} />
      <AccountSheet open={account} onClose={() => setAccount(false)} />
      <Pops notice={notice} raised onReopen={compose} onView={() => pickBox('sent')} />
      {draft && <Compose key={draft.k} draft={draft} onClose={closeCompose} />}
    </View>
  );
}

export default function App() {
  // Over-the-air updates: check on launch and every time the app comes back to the front (a resident iOS app never "launches" again).
  useEffect(() => {
    if (__DEV__ || !Updates.isEnabled) return;
    const check = async () => { try { const r = await Updates.checkForUpdateAsync(); if (r.isAvailable) await Updates.fetchUpdateAsync(); } catch { /* offline */ } };
    check();
    const sub = AppState.addEventListener('change', (s) => { if (s === 'active') check(); });
    return () => sub.remove();
  }, []);
  return (
    <SafeAreaProvider>
      <MailProvider><Shell /></MailProvider>
    </SafeAreaProvider>
  );
}
