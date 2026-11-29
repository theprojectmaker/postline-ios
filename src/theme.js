// Gmail (Material 3) palette: white list, light-blue "Compose" button, pale search pill, Google blue for actions.
import { StyleSheet } from 'react-native';

export const T = {
  bg: '#FFFFFF', read: '#F6F8FC', group: '#F6F8FC', card: '#FFFFFF', ink: '#1F1F1F', text: '#1F1F1F', sub: '#444746', faint: '#5E5E5E',
  line: '#E3E3E3', outline: '#747775', pill: '#E9EEF6', fill: '#E9EEF6',
  tint: '#0B57D0', tintDark: '#0842A0', tintSoft: '#D3E3FD', chip: '#C2E7FF', chipInk: '#001D35',
  star: '#F4B400', red: '#B3261E', amber: '#F29900', green: '#188038', logo: '#EA4335', dark: '#2D2E30',
  pad: 16,
};
export const hair = StyleSheet.hairlineWidth;
export const WIDE = 820;      // from this width: list + conversation side by side (iPad)
export const LISTW = 400;

// Gmail's letter avatars: a stable colour per sender.
const AV = ['#D93025', '#E8710A', '#1E8E3E', '#1A73E8', '#9334E6', '#129EAF', '#B80672', '#5F6368', '#C26401', '#188038'];
export const avatarColor = (s = '') => { let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0; return AV[h % AV.length]; };

export const UI_REV = 'v5 · menu fix, swipe archive, fast sync'; // shown in the account sheet (tap your picture) so the installed build can be told apart
