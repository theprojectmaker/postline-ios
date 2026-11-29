// Postline — your Gmail, through the locked network, laid out like the Gmail app.
// iPad: list on the left, conversation on the right. iPhone: list, then the conversation. The menu (☰) opens the drawer.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BackHandler, PanResponder, StatusBar, View, Text, useWindowDimensions } from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import * as Updates from 'expo-updates';
import * as Notifications from 'expo-notifications';
import { AppState } from 'react-native';
import { MailProvider, useMail } from './src/store';
import { AccountSheet, Banner, Compose, Conversation, Drawer, SendBanner, SettingsSheet, ThreadList, UndoBar } from './src/views';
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
  const { act } = useMail();
  const compose = useCallback((d) => setDraft(d || {}), []);
  // tapping a new-mail notification opens that conversation
  useEffect(() => {
    const open = (r) => { const d = r && r.notification && r.notification.request.content.data; if (d && d.kind === 'mail' && d.id) { setBox('inbox'); setOpenId(d.id); } };
    Notifications.getLastNotificationResponseAsync().then(open).catch(() => {});
    const sub = Notifications.addNotificationResponseReceivedListener(open);
    return () => sub.remove();
  }, []);
  const pickBox = (k) => { setBox(k); setOpenId(null); };

  useEffect(() => { // Android back (harmless on iOS)
    const h = BackHandler.addEventListener('hardwareBackPress', () => { if (drawer) { setDrawer(false); return true; } if (openId) { setOpenId(null); return true; } return false; });
    return () => h.remove();
  }, [openId, drawer]);

  const list = <ThreadList box={box} openId={openId} onOpen={setOpenId} onMenu={() => { act.diag('menu button pressed'); setDrawer(true); }} onAvatar={() => setAccount(true)} onCompose={compose} wide={wide} />;
  const conv = openId ? <Conversation key={openId} id={openId} wide={wide} onBack={() => setOpenId(null)} onGone={() => setOpenId(null)} onCompose={compose} />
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
      <UndoBar />
      <SendBanner />
      {draft && <Compose key={JSON.stringify(draft).length + (draft.threadId || '')} draft={draft} onClose={() => setDraft(null)} />}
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
