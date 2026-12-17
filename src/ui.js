// Small shared pieces: icons, round profile pictures, the pop-up at the bottom, file rows.
import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Animated, Easing, Image, Pressable, StyleSheet, Text, View } from 'react-native';
import { MaterialIcons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import * as Sharing from 'expo-sharing';
import { T, avatarColor } from './theme';
import { initial, parseAddr } from './util';
import { useMail } from './store';
import { Glass } from './glass';

export const press = (fn) => () => { Haptics.selectionAsync().catch(() => {}); fn(); };
export const Icon = ({ name, size = 24, color = T.sub, style }) => <MaterialIcons name={name} size={size} color={color} style={style} />;
export function IconBtn({ name, onPress, color = T.sub, disabled, size = 24, label }) {
  return (
    <Pressable onPress={press(onPress)} disabled={disabled} hitSlop={4} accessibilityRole="button" accessibilityLabel={label} style={({ pressed }) => [{ padding: 10, borderRadius: 24, backgroundColor: pressed ? '#0000000F' : 'transparent', opacity: disabled ? 0.35 : 1 }]}>
      <Icon name={name} size={size} color={color} />
    </Pressable>
  );
}
/** The person's Google profile picture; a coloured letter until (or unless) there is one. */
export function Avatar({ who, size = 40 }) {
  const { pics, status } = useMail();
  let email = parseAddr(who).email.toLowerCase();
  if (email === 'me' && status) email = String(status.account || '').toLowerCase();
  const pic = pics[email], r = { width: size, height: size, borderRadius: size / 2 };
  if (pic) return <Image source={{ uri: pic }} style={[r, { backgroundColor: T.fill }]} accessibilityIgnoresInvertColors />;
  return <View style={[r, { backgroundColor: avatarColor(email), alignItems: 'center', justifyContent: 'center' }]}><Text style={{ color: '#fff', fontSize: size * 0.45, fontWeight: '500' }}>{initial(who)}</Text></View>;
}
export const fileSize = (n) => (!n ? '' : n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');
export const fileLook = (a) => { const n = String(a.name || ''), m = a.mime || a.type || ''; return /^image\//.test(m) || /\.(png|jpe?g|gif|webp|heic)$/i.test(n) ? ['image', '#D93025', 'pic'] : /pdf/.test(m) || /\.pdf$/i.test(n) ? ['picture-as-pdf', '#D93025', 'pdf'] : /sheet|excel|csv/.test(m) || /\.(xlsx?|csv)$/i.test(n) ? ['table-chart', '#188038', 'doc'] : /presentation|powerpoint/.test(m) || /\.pptx?$/i.test(n) ? ['slideshow', '#E37400', 'doc'] : ['description', '#1A73E8', 'doc']; };

/** Opens an attachment: downloads it once, then shows the system preview/share sheet. */
export function useFile(a, key) {
  const { openAttachment } = useMail();
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const open = async () => {
    if (busy) return;
    setBusy(true); setMsg('Opening…');
    try {
      const r = await openAttachment(a, setMsg, key);
      setMsg('');
      if (await Sharing.isAvailableAsync()) await Sharing.shareAsync(r.uri, { mimeType: r.mime || undefined, dialogTitle: r.name });
      else Alert.alert('Saved', r.name + ' was downloaded.');
    } catch (e) { setMsg(String(e.message || e).slice(0, 90)); setTimeout(() => setMsg(''), 6000); } finally { setBusy(false); }
  };
  return { msg, busy, open };
}
export function FileRow({ a, k, sub, flat }) {
  const { msg, busy, open } = useFile(a, k);
  const [ic, col] = fileLook(a);
  return (
    <Pressable onPress={press(open)} accessibilityLabel={'Open ' + a.name} style={({ pressed }) => [flat ? u.flat : u.file, pressed && { backgroundColor: '#E8EDF5' }]}>
      <View style={[u.fileI, { backgroundColor: col + '14' }]}><Icon name={ic} size={22} color={col} /></View>
      <View style={{ flex: 1 }}>
        <Text style={{ color: T.ink, fontSize: 15 }} numberOfLines={1}>{a.name}</Text>
        <Text style={{ color: msg ? T.tint : T.faint, fontSize: 13, marginTop: 1 }} numberOfLines={1}>{msg || [sub, fileSize(a.size)].filter(Boolean).join('  ·  ') || 'Tap to open'}</Text>
      </View>
      {busy ? <ActivityIndicator size="small" /> : <Icon name="file-download" size={22} color={T.sub} />}
    </Pressable>
  );
}

/** The pop-up at the bottom of the screen ("Sending… Undo", "Sent", "1 archived"). Slides in and out; `show` = what to say or null. */
export function Pop({ show, bottom }) {
  const y = useRef(new Animated.Value(0)).current;
  const last = useRef(show); if (show) last.current = show;
  const [vis, setVis] = useState(!!show);
  useEffect(() => {
    if (show) { setVis(true); Animated.spring(y, { toValue: 1, useNativeDriver: true, friction: 10, tension: 80 }).start(); }
    else Animated.timing(y, { toValue: 0, duration: 200, easing: Easing.in(Easing.cubic), useNativeDriver: true }).start(({ finished }) => finished && setVis(false));
  }, [!!show]); // eslint-disable-line react-hooks/exhaustive-deps
  const s = last.current;
  if (!vis || !s) return null;
  return (
    <Animated.View pointerEvents={show ? 'box-none' : 'none'} style={[u.popW, { bottom, transform: [{ translateY: y.interpolate({ inputRange: [0, 1], outputRange: [bottom + 90, 0] }) }] }]}>
      <Glass style={u.pop} accessibilityLiveRegion="polite">
        {s.busy ? <ActivityIndicator size="small" color={T.tint} /> : s.icon ? <Icon name={s.icon} size={22} color={s.color || T.sub} /> : null}
        <View style={{ flex: 1 }}>
          <Text style={{ color: T.ink, fontSize: 15, fontWeight: '500' }} numberOfLines={1}>{s.text}</Text>
          {!!s.sub && <Text style={{ color: T.sub, fontSize: 13 }} numberOfLines={2}>{s.sub}</Text>}
        </View>
        {!!s.btn && <Pressable onPress={press(s.onBtn)} hitSlop={12} accessibilityRole="button" style={({ pressed }) => [u.popB, pressed && { backgroundColor: '#0B57D01F' }]}><Text style={{ color: T.tint, fontSize: 15, fontWeight: '700' }}>{s.btn}</Text></Pressable>}
      </Glass>
    </Animated.View>
  );
}

const u = StyleSheet.create({
  file: { flexDirection: 'row', alignItems: 'center', gap: 12, borderRadius: 16, paddingLeft: 10, paddingRight: 14, paddingVertical: 9, marginTop: 8, borderWidth: 1, borderColor: T.line },
  flat: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 16, paddingVertical: 11 },
  fileI: { width: 40, height: 40, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  popW: { position: 'absolute', left: 12, right: 12, alignItems: 'center', zIndex: 90 },
  pop: { flexDirection: 'row', alignItems: 'center', gap: 12, width: '100%', maxWidth: 460, minHeight: 54, borderRadius: 27, paddingLeft: 20, paddingRight: 10, paddingVertical: 8 },
  popB: { paddingHorizontal: 14, paddingVertical: 9, borderRadius: 20 },
});
