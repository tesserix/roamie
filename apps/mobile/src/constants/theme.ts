import { Platform, type ViewStyle } from 'react-native';

import { useAccessibility, useAppColorScheme } from '@/lib/accessibility';

const palette = {
  light: {
    text: '#10201E',
    muted: '#55625F',
    faint: '#606D6A',
    background: '#F8F6F1',
    surface: '#FFFFFF',
    card: '#EFECE4',
    border: '#E1DCD0',
    borderStrong: '#848B85',
    accent: '#0F6A62',
    accentSoft: '#DFF1ED',
    onAccent: '#FFFFFF',
    sun: '#F4C76B',
    onSun: '#10201E',
    warn: '#B54708',
    warnSoft: '#FEF0E1',
    danger: '#C92A1E',
    dangerSoft: '#FCEAE7',
  },
  dark: {
    text: '#EEF5F3',
    muted: '#A4B5B1',
    faint: '#8FA19D',
    background: '#0A1413',
    surface: '#121E1D',
    card: '#1A2928',
    border: '#2A3C3A',
    borderStrong: '#627672',
    accent: '#5CCFC0',
    accentSoft: '#12352F',
    onAccent: '#04241F',
    sun: '#F4C76B',
    onSun: '#0A1413',
    warn: '#F79009',
    warnSoft: '#35230F',
    danger: '#FF7A70',
    dangerSoft: '#3A1614',
  },
} as const;

export type Colors = { [K in keyof typeof palette.light]: string };

export function useColors(): Colors {
  const dark = useAppColorScheme() === 'dark';
  const { highContrast } = useAccessibility();
  const base = palette[dark ? 'dark' : 'light'];
  return highContrast ? { ...base, text: dark ? '#FFFFFF' : '#000000', muted: dark ? '#F2F4F7' : '#344054', faint: dark ? '#D0D5DD' : '#475467', border: dark ? '#D0D5DD' : '#475467', borderStrong: dark ? '#D0D5DD' : '#475467' } : base;
}

export const space = { xxs: 2, xs: 4, sm: 8, md: 16, lg: 24, xl: 32, xxl: 48 } as const;
export const radius = { xs: 8, sm: 12, md: 16, lg: 22, pill: 999 } as const;
export const touch = 48;

export const font = {
  display: { fontSize: 40, lineHeight: 46, fontWeight: '700', letterSpacing: -1 },
  largeTitle: { fontSize: 32, lineHeight: 38, fontWeight: '700', letterSpacing: -0.8 },
  title: { fontSize: 22, lineHeight: 28, fontWeight: '700', letterSpacing: -0.3 },
  headline: { fontSize: 17, lineHeight: 22, fontWeight: '600' },
  body: { fontSize: 16, lineHeight: 23 },
  subhead: { fontSize: 15, lineHeight: 20, fontWeight: '600' },
  caption: { fontSize: 13, lineHeight: 18 },
  overline: { fontSize: 12, lineHeight: 16, fontWeight: '700', letterSpacing: 0.8, textTransform: 'uppercase' },
} as const;

type Shadow = Pick<ViewStyle, 'shadowColor' | 'shadowOpacity' | 'shadowRadius' | 'shadowOffset' | 'elevation'>;
export const lift: Shadow = Platform.select({
  ios: { shadowColor: '#10201E', shadowOpacity: 0.06, shadowRadius: 12, shadowOffset: { width: 0, height: 4 } },
  default: { elevation: 2 },
});
export const liftHigh: Shadow = Platform.select({
  ios: { shadowColor: '#10201E', shadowOpacity: 0.12, shadowRadius: 24, shadowOffset: { width: 0, height: 10 } },
  default: { elevation: 6 },
});
