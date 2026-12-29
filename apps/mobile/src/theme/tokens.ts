import { Platform, type TextStyle, type ViewStyle } from 'react-native';
import type { HrZone, PaceZone, PhaseType, WorkoutType } from '@openrunner/core';

export type ThemeMode = 'dark' | 'light';

export interface SemanticColorToken {
  solid: string;
  fg: string;
  bg: string;
  border: string;
}

export interface ThemeColors {
  mode: ThemeMode;
  bg: string;
  surface: string;
  surfaceElevated: string;
  surfaceMuted: string;
  border: string;
  borderStrong: string;
  textPrimary: string;
  textSecondary: string;
  textMuted: string;
  textInverse: string;

  /** High-visibility outdoor athletic brand accents */
  accent: string;
  accentPressed: string;
  accentText: string;
  accentSoft: string;
  accentBorder: string;

  emerald: string;
  emeraldSoft: string;
  sky: string;
  skySoft: string;
  amber: string;
  amberSoft: string;
  danger: string;
  dangerSoft: string;
  purple: string;
  purpleSoft: string;

  /** Semantic status aliases */
  success: string;
  warning: string;
  info: string;

  /** Dedicated Live Run HUD surfaces (always high contrast outdoors) */
  hudBg: string;
  hudSurface: string;
  hudBorder: string;
  hudTextPrimary: string;
  hudTextSecondary: string;

  /** Modal backdrop */
  overlay: string;

  /** Tab bar */
  tabBarBg: string;
  tabBarBorder: string;
  tabInactive: string;
  tabActive: string;

  /** Semantic domain palettes */
  paceZones: Record<PaceZone, SemanticColorToken>;
  phases: Record<PhaseType, SemanticColorToken>;
  hrZones: Record<HrZone, SemanticColorToken>;
  charts: {
    ctl: string;
    atl: string;
    tsbPositive: string;
    tsbNegative: string;
    routeStroke: string;
    routeGlow: string;
    elevationFill: string;
    elevationStroke: string;
    hrLine: string;
    paceLine: string;
    gapLine: string;
    gridLine: string;
  };
}

export const SPACING = {
  xxs: 2,
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 20,
  xxl: 24,
  xxxl: 32,
  section: 40,
} as const;

export const RADIUS = {
  xs: 6,
  sm: 10,
  md: 14,
  lg: 18,
  xl: 24,
  pill: 9999,
} as const;

const MONO_FONT_FAMILY = Platform.select({
  ios: 'Menlo',
  android: 'monospace',
  default: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
});

const SANS_FONT_FAMILY = Platform.select({
  ios: 'System',
  android: 'sans-serif',
  default: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif',
});

export interface TypographyScale {
  hudHero: TextStyle;
  hudMetric: TextStyle;
  hudSubMetric: TextStyle;
  display: TextStyle;
  h1: TextStyle;
  h2: TextStyle;
  h3: TextStyle;
  body: TextStyle;
  bodyStrong: TextStyle;
  caption: TextStyle;
  captionStrong: TextStyle;
  micro: TextStyle;
  mono: TextStyle;
  monoStrong: TextStyle;
  label: TextStyle;
}

export const TYPOGRAPHY: TypographyScale = {
  hudHero: {
    fontFamily: SANS_FONT_FAMILY,
    fontSize: 64,
    lineHeight: 70,
    fontWeight: '800',
    letterSpacing: -2,
    fontVariant: ['tabular-nums'],
  },
  hudMetric: {
    fontFamily: SANS_FONT_FAMILY,
    fontSize: 34,
    lineHeight: 40,
    fontWeight: '700',
    letterSpacing: -1,
    fontVariant: ['tabular-nums'],
  },
  hudSubMetric: {
    fontFamily: MONO_FONT_FAMILY,
    fontSize: 22,
    lineHeight: 28,
    fontWeight: '700',
    letterSpacing: -0.5,
    fontVariant: ['tabular-nums'],
  },
  display: {
    fontFamily: SANS_FONT_FAMILY,
    fontSize: 32,
    lineHeight: 38,
    fontWeight: '800',
    letterSpacing: -0.8,
  },
  h1: {
    fontFamily: SANS_FONT_FAMILY,
    fontSize: 24,
    lineHeight: 30,
    fontWeight: '700',
    letterSpacing: -0.4,
  },
  h2: {
    fontFamily: SANS_FONT_FAMILY,
    fontSize: 18,
    lineHeight: 24,
    fontWeight: '700',
    letterSpacing: -0.2,
  },
  h3: {
    fontFamily: SANS_FONT_FAMILY,
    fontSize: 15,
    lineHeight: 21,
    fontWeight: '700',
  },
  body: {
    fontFamily: SANS_FONT_FAMILY,
    fontSize: 14,
    lineHeight: 20,
    fontWeight: '400',
  },
  bodyStrong: {
    fontFamily: SANS_FONT_FAMILY,
    fontSize: 14,
    lineHeight: 20,
    fontWeight: '600',
  },
  caption: {
    fontFamily: SANS_FONT_FAMILY,
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '500',
  },
  captionStrong: {
    fontFamily: SANS_FONT_FAMILY,
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '700',
  },
  micro: {
    fontFamily: SANS_FONT_FAMILY,
    fontSize: 10,
    lineHeight: 14,
    fontWeight: '600',
    letterSpacing: 0.4,
  },
  mono: {
    fontFamily: MONO_FONT_FAMILY,
    fontSize: 13,
    lineHeight: 18,
    fontWeight: '500',
    fontVariant: ['tabular-nums'],
  },
  monoStrong: {
    fontFamily: MONO_FONT_FAMILY,
    fontSize: 14,
    lineHeight: 18,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  label: {
    fontFamily: SANS_FONT_FAMILY,
    fontSize: 11,
    lineHeight: 14,
    fontWeight: '700',
    letterSpacing: 0.8,
    textTransform: 'uppercase',
  },
};

export const DARK_PACE_ZONES: Record<PaceZone, SemanticColorToken> = {
  RECOVERY: {
    solid: '#64748B',
    fg: '#CBD5E1',
    bg: 'rgba(100, 116, 139, 0.20)',
    border: 'rgba(148, 163, 184, 0.40)',
  },
  E: {
    solid: '#10B981',
    fg: '#34D399',
    bg: 'rgba(16, 185, 129, 0.16)',
    border: 'rgba(16, 185, 129, 0.42)',
  },
  M: {
    solid: '#38BDF8',
    fg: '#7DD3FC',
    bg: 'rgba(56, 189, 248, 0.16)',
    border: 'rgba(56, 189, 248, 0.42)',
  },
  T: {
    solid: '#F59E0B',
    fg: '#FBBF24',
    bg: 'rgba(245, 158, 11, 0.16)',
    border: 'rgba(245, 158, 11, 0.45)',
  },
  I: {
    solid: '#FF5A1F',
    fg: '#FF7A47',
    bg: 'rgba(255, 90, 31, 0.18)',
    border: 'rgba(255, 90, 31, 0.50)',
  },
  R: {
    solid: '#EF4444',
    fg: '#F87171',
    bg: 'rgba(239, 68, 68, 0.18)',
    border: 'rgba(239, 68, 68, 0.48)',
  },
  FREE: {
    solid: '#A855F7',
    fg: '#C084FC',
    bg: 'rgba(168, 85, 247, 0.16)',
    border: 'rgba(168, 85, 247, 0.42)',
  },
};

export const LIGHT_PACE_ZONES: Record<PaceZone, SemanticColorToken> = {
  RECOVERY: {
    solid: '#64748B',
    fg: '#475569',
    bg: '#F1F5F9',
    border: '#CBD5E1',
  },
  E: {
    solid: '#10B981',
    fg: '#047857',
    bg: '#ECFDF5',
    border: '#6EE7B7',
  },
  M: {
    solid: '#0284C7',
    fg: '#0369A1',
    bg: '#F0F9FF',
    border: '#7DD3FC',
  },
  T: {
    solid: '#D97706',
    fg: '#B45309',
    bg: '#FFFBEB',
    border: '#FCD34D',
  },
  I: {
    solid: '#FF5A1F',
    fg: '#C2410C',
    bg: '#FFF3ED',
    border: '#FDBA74',
  },
  R: {
    solid: '#DC2626',
    fg: '#B91C1C',
    bg: '#FEF2F2',
    border: '#FCA5A5',
  },
  FREE: {
    solid: '#9333EA',
    fg: '#7E22CE',
    bg: '#FAF5FF',
    border: '#D8B4FE',
  },
};

export const DARK_PHASE_COLORS: Record<PhaseType, SemanticColorToken> = {
  base: {
    solid: '#10B981',
    fg: '#34D399',
    bg: 'rgba(16, 185, 129, 0.16)',
    border: 'rgba(16, 185, 129, 0.42)',
  },
  build: {
    solid: '#38BDF8',
    fg: '#7DD3FC',
    bg: 'rgba(56, 189, 248, 0.16)',
    border: 'rgba(56, 189, 248, 0.42)',
  },
  peak: {
    solid: '#FF5A1F',
    fg: '#FF7A47',
    bg: 'rgba(255, 90, 31, 0.18)',
    border: 'rgba(255, 90, 31, 0.48)',
  },
  taper: {
    solid: '#F59E0B',
    fg: '#FBBF24',
    bg: 'rgba(245, 158, 11, 0.16)',
    border: 'rgba(245, 158, 11, 0.45)',
  },
  recovery: {
    solid: '#14B8A6',
    fg: '#2DD4BF',
    bg: 'rgba(20, 184, 166, 0.16)',
    border: 'rgba(20, 184, 166, 0.42)',
  },
};

export const LIGHT_PHASE_COLORS: Record<PhaseType, SemanticColorToken> = {
  base: {
    solid: '#10B981',
    fg: '#047857',
    bg: '#ECFDF5',
    border: '#6EE7B7',
  },
  build: {
    solid: '#0284C7',
    fg: '#0369A1',
    bg: '#F0F9FF',
    border: '#7DD3FC',
  },
  peak: {
    solid: '#FF5A1F',
    fg: '#C2410C',
    bg: '#FFF3ED',
    border: '#FDBA74',
  },
  taper: {
    solid: '#D97706',
    fg: '#B45309',
    bg: '#FFFBEB',
    border: '#FCD34D',
  },
  recovery: {
    solid: '#0D9488',
    fg: '#0F766E',
    bg: '#F0FDFA',
    border: '#5EEAD4',
  },
};

export const DARK_HR_ZONES: Record<HrZone, SemanticColorToken> = {
  Z1: DARK_PACE_ZONES.RECOVERY,
  Z2: DARK_PACE_ZONES.E,
  Z3: DARK_PACE_ZONES.M,
  Z4: DARK_PACE_ZONES.T,
  Z5: DARK_PACE_ZONES.R,
};

export const LIGHT_HR_ZONES: Record<HrZone, SemanticColorToken> = {
  Z1: LIGHT_PACE_ZONES.RECOVERY,
  Z2: LIGHT_PACE_ZONES.E,
  Z3: LIGHT_PACE_ZONES.M,
  Z4: LIGHT_PACE_ZONES.T,
  Z5: LIGHT_PACE_ZONES.R,
};

export const DARK_COLORS: ThemeColors = {
  mode: 'dark',
  bg: '#090D16',
  surface: '#111827',
  surfaceElevated: '#1A2438',
  surfaceMuted: '#0D1320',
  border: '#23314A',
  borderStrong: '#33486B',
  textPrimary: '#F8FAFC',
  textSecondary: '#94A3B8',
  textMuted: '#64748B',
  textInverse: '#090D16',

  accent: '#FF5A1F',
  accentPressed: '#E64A12',
  accentText: '#FF7A47',
  accentSoft: 'rgba(255, 90, 31, 0.16)',
  accentBorder: 'rgba(255, 90, 31, 0.45)',

  emerald: '#10B981',
  emeraldSoft: 'rgba(16, 185, 129, 0.16)',
  sky: '#38BDF8',
  skySoft: 'rgba(56, 189, 248, 0.16)',
  amber: '#F59E0B',
  amberSoft: 'rgba(245, 158, 11, 0.16)',
  danger: '#EF4444',
  dangerSoft: 'rgba(239, 68, 68, 0.16)',
  purple: '#A855F7',
  purpleSoft: 'rgba(168, 85, 247, 0.16)',

  success: '#10B981',
  warning: '#F59E0B',
  info: '#38BDF8',

  hudBg: '#04070E',
  hudSurface: '#0F172A',
  hudBorder: '#1E293B',
  hudTextPrimary: '#FFFFFF',
  hudTextSecondary: '#94A3B8',

  overlay: 'rgba(4, 7, 14, 0.78)',

  tabBarBg: '#0C1220',
  tabBarBorder: '#1E2B42',
  tabInactive: '#64748B',
  tabActive: '#FF5A1F',

  paceZones: DARK_PACE_ZONES,
  phases: DARK_PHASE_COLORS,
  hrZones: DARK_HR_ZONES,
  charts: {
    ctl: '#38BDF8',
    atl: '#FF5A1F',
    tsbPositive: '#10B981',
    tsbNegative: '#F59E0B',
    routeStroke: '#FF5A1F',
    routeGlow: 'rgba(255, 90, 31, 0.35)',
    elevationFill: 'rgba(56, 189, 248, 0.18)',
    elevationStroke: '#38BDF8',
    hrLine: '#EF4444',
    paceLine: '#38BDF8',
    gapLine: '#10B981',
    gridLine: 'rgba(148, 163, 184, 0.14)',
  },
};

export const LIGHT_COLORS: ThemeColors = {
  mode: 'light',
  bg: '#F3F6FB',
  surface: '#FFFFFF',
  surfaceElevated: '#FFFFFF',
  surfaceMuted: '#EAF0F7',
  border: '#D5DFEC',
  borderStrong: '#B4C3D8',
  textPrimary: '#0B1220',
  textSecondary: '#475569',
  textMuted: '#64748B',
  textInverse: '#FFFFFF',

  accent: '#FF5A1F',
  accentPressed: '#DC440E',
  accentText: '#D9410C',
  accentSoft: '#FFF2EC',
  accentBorder: '#FDBA74',

  emerald: '#10B981',
  emeraldSoft: '#ECFDF5',
  sky: '#0284C7',
  skySoft: '#F0F9FF',
  amber: '#D97706',
  amberSoft: '#FFFBEB',
  danger: '#DC2626',
  dangerSoft: '#FEF2F2',
  purple: '#9333EA',
  purpleSoft: '#FAF5FF',

  success: '#059669',
  warning: '#D97706',
  info: '#0284C7',

  hudBg: '#090D16',
  hudSurface: '#111827',
  hudBorder: '#24324B',
  hudTextPrimary: '#F8FAFC',
  hudTextSecondary: '#94A3B8',

  overlay: 'rgba(11, 18, 32, 0.56)',

  tabBarBg: '#FFFFFF',
  tabBarBorder: '#D5DFEC',
  tabInactive: '#64748B',
  tabActive: '#FF5A1F',

  paceZones: LIGHT_PACE_ZONES,
  phases: LIGHT_PHASE_COLORS,
  hrZones: LIGHT_HR_ZONES,
  charts: {
    ctl: '#0284C7',
    atl: '#FF5A1F',
    tsbPositive: '#059669',
    tsbNegative: '#D97706',
    routeStroke: '#FF5A1F',
    routeGlow: 'rgba(255, 90, 31, 0.28)',
    elevationFill: 'rgba(2, 132, 199, 0.15)',
    elevationStroke: '#0284C7',
    hrLine: '#DC2626',
    paceLine: '#0284C7',
    gapLine: '#059669',
    gridLine: 'rgba(15, 23, 42, 0.08)',
  },
};

export interface ThemeShadows {
  card: ViewStyle;
  elevated: ViewStyle;
  accentGlow: ViewStyle;
}

const DARK_SHADOWS: ThemeShadows = {
  card: Platform.select({
    web: { boxShadow: '0 4px 14px rgba(0, 0, 0, 0.32)' } as ViewStyle,
    default: {
      shadowColor: '#000000',
      shadowOffset: { width: 0, height: 4 },
      shadowOpacity: 0.32,
      shadowRadius: 10,
      elevation: 4,
    },
  }),
  elevated: Platform.select({
    web: { boxShadow: '0 10px 28px rgba(0, 0, 0, 0.48)' } as ViewStyle,
    default: {
      shadowColor: '#000000',
      shadowOffset: { width: 0, height: 8 },
      shadowOpacity: 0.44,
      shadowRadius: 16,
      elevation: 8,
    },
  }),
  accentGlow: Platform.select({
    web: { boxShadow: '0 6px 20px rgba(255, 90, 31, 0.35)' } as ViewStyle,
    default: {
      shadowColor: '#FF5A1F',
      shadowOffset: { width: 0, height: 6 },
      shadowOpacity: 0.35,
      shadowRadius: 12,
      elevation: 6,
    },
  }),
};

const LIGHT_SHADOWS: ThemeShadows = {
  card: Platform.select({
    web: { boxShadow: '0 2px 10px rgba(15, 23, 42, 0.06)' } as ViewStyle,
    default: {
      shadowColor: '#0F172A',
      shadowOffset: { width: 0, height: 2 },
      shadowOpacity: 0.06,
      shadowRadius: 8,
      elevation: 2,
    },
  }),
  elevated: Platform.select({
    web: { boxShadow: '0 8px 24px rgba(15, 23, 42, 0.12)' } as ViewStyle,
    default: {
      shadowColor: '#0F172A',
      shadowOffset: { width: 0, height: 6 },
      shadowOpacity: 0.12,
      shadowRadius: 14,
      elevation: 6,
    },
  }),
  accentGlow: Platform.select({
    web: { boxShadow: '0 6px 18px rgba(255, 90, 31, 0.26)' } as ViewStyle,
    default: {
      shadowColor: '#FF5A1F',
      shadowOffset: { width: 0, height: 4 },
      shadowOpacity: 0.25,
      shadowRadius: 10,
      elevation: 5,
    },
  }),
};

export interface ThemeTokens {
  mode: ThemeMode;
  colors: ThemeColors;
  spacing: typeof SPACING;
  radius: typeof RADIUS;
  typography: TypographyScale;
  shadows: ThemeShadows;
}

export const DARK_THEME: ThemeTokens = {
  mode: 'dark',
  colors: DARK_COLORS,
  spacing: SPACING,
  radius: RADIUS,
  typography: TYPOGRAPHY,
  shadows: DARK_SHADOWS,
};

export const LIGHT_THEME: ThemeTokens = {
  mode: 'light',
  colors: LIGHT_COLORS,
  spacing: SPACING,
  radius: RADIUS,
  typography: TYPOGRAPHY,
  shadows: LIGHT_SHADOWS,
};

export function getTheme(mode: ThemeMode): ThemeTokens {
  return mode === 'light' ? LIGHT_THEME : DARK_THEME;
}

export function getPaceZoneToken(zone: PaceZone, mode: ThemeMode = 'dark'): SemanticColorToken {
  return mode === 'light' ? LIGHT_PACE_ZONES[zone] : DARK_PACE_ZONES[zone];
}

export function getPhaseTypeToken(phase: PhaseType, mode: ThemeMode = 'dark'): SemanticColorToken {
  return mode === 'light' ? LIGHT_PHASE_COLORS[phase] : DARK_PHASE_COLORS[phase];
}

export function getWorkoutTypePaceZone(type: WorkoutType): PaceZone {
  switch (type) {
    case 'recovery':
    case 'rest':
    case 'cross_training':
      return 'RECOVERY';
    case 'easy':
    case 'long':
    case 'strides':
      return 'E';
    case 'marathon_pace':
    case 'progression':
      return 'M';
    case 'tempo':
    case 'threshold':
      return 'T';
    case 'interval':
    case 'fartlek':
      return 'I';
    case 'repetition':
    case 'race':
      return 'R';
    default:
      return 'FREE';
  }
}
