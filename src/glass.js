// Liquid Glass surfaces: Apple's real material on iOS 26 and later, a clean translucent white everywhere else.
import React from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import { GlassView, isLiquidGlassAvailable } from 'expo-glass-effect';

export const REAL_GLASS = Platform.OS === 'ios' && (() => { try { return isLiquidGlassAvailable(); } catch { return false; } })();
export function Glass({ style, tint, interactive, children, ...rest }) {
  if (REAL_GLASS) return <GlassView glassEffectStyle="regular" colorScheme="light" tintColor={tint} isInteractive={!!interactive} style={style} {...rest}>{children}</GlassView>;
  return <View style={[s.plain, tint ? { backgroundColor: tint } : null, style]} {...rest}>{children}</View>;
}
const s = StyleSheet.create({
  plain: { backgroundColor: 'rgba(255,255,255,0.86)', borderWidth: StyleSheet.hairlineWidth, borderColor: 'rgba(0,0,0,0.08)', shadowColor: '#1F2A44', shadowOpacity: 0.16, shadowRadius: 16, shadowOffset: { width: 0, height: 5 }, elevation: 8, ...(Platform.OS === 'web' ? { backdropFilter: 'blur(18px) saturate(1.6)' } : null) },
});
