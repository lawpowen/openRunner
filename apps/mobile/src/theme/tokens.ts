import { Platform, type TextStyle, type ViewStyle } from 'react-native';
import type { HrZone, PaceZone, PhaseType, WorkoutType } from '@openrunner/core';

export type ThemeMode = 'dark' | 'light';

/**
 * All 10 curated openRunner visual design skins (01–10):
 * - 'swiss'    (01): Swiss Track & Paper — Warm paper, crisp hairlines, Track Vermilion (#FF4500)
 * - 'volt'     (02): Carbon Speed OLED — Pitch black, borderless tonal depth, kinetic Volt (#CCFF00)
 * - 'chrono'   (03): Field Chrono Hardware — Industrial titanium paper + recessed dark LCD modules
 * - 'aero'     (04): Aero Soft Spatial — Alabaster mist, 24px soft-shadow squircles, Cobalt (#0066FF)
 * - 'alpine'   (05): Alpine Topo Slate — Volcanic obsidian, basalt cards w/ 3px left bar, Glacier Mint (#2EE59D)
 * - 'zine'     (06): Sprint Press Zine — Neo-brutalist newsprint, 2px ink frames & offset shadows
 * - 'nordic'   (07): Nordic Stride — Pure porcelain canvas, recessed soft-gray wells, Klein Blue (#1E40FF)
 * - 'heritage' (08): Tracksmith Heritage — Linen ivory, forest racing green hero cards, gold medals, serif display
 * - 'titanium' (09): Midnight Titanium Pro — Smoked titanium dark, 1px metallic rim, Electric Ice (#38BDF8)
 * - 'ekiden'   (10): Tokyo Ekiden Bento — Japanese daylight bento grid + vertical transit-rail steps
 */
export type ThemeSkinId =
  | 'swiss'
  | 'volt'
  | 'chrono'
  | 'aero'
  | 'alpine'
  | 'zine'
  | 'nordic'
  | 'heritage'
  | 'titanium'
  | 'ekiden';

export interface ThemeSkinMeta {
  id: ThemeSkinId;
  code: '01' | '02' | '03' | '04' | '05' | '06' | '07' | '08' | '09' | '10';
  mode: ThemeMode;
  nameEn: string;
  nameZh: string;
  shortEn: string;
  shortZh: string;
  swatches: [string, string, string, string];
}

export const THEME_SKINS: readonly ThemeSkinMeta[] = [
  {
    id: 'swiss',
    code: '01',
    mode: 'light',
    nameEn: 'Swiss Track & Paper',
    nameZh: '瑞士编辑纸感',
    shortEn: 'Swiss',
    shortZh: '瑞士纸感',
    swatches: ['#F6F5F0', '#FFFFFF', '#121212', '#FF4500'],
  },
  {
    id: 'volt',
    code: '02',
    mode: 'dark',
    nameEn: 'Carbon Speed OLED',
    nameZh: '碳板极速 OLED',
    shortEn: 'Volt',
    shortZh: '碳板极速',
    swatches: ['#000000', '#141417', '#FFFFFF', '#CCFF00'],
  },
  {
    id: 'chrono',
    code: '03',
    mode: 'light',
    nameEn: 'Field Chrono Hardware',
    nameZh: '精密硬件仪表',
    shortEn: 'Chrono',
    shortZh: '精密仪表',
    swatches: ['#E9E7E0', '#181A1C', '#FF4F00', '#008F7A'],
  },
  {
    id: 'aero',
    code: '04',
    mode: 'light',
    nameEn: 'Aero Soft Spatial',
    nameZh: '苹果柔光健康',
    shortEn: 'Aero',
    shortZh: '柔光健康',
    swatches: ['#F2F4F9', '#FFFFFF', '#0066FF', '#00B884'],
  },
  {
    id: 'alpine',
    code: '05',
    mode: 'dark',
    nameEn: 'Alpine Topo Slate',
    nameZh: '越野等高线战术',
    shortEn: 'Alpine',
    shortZh: '越野战术',
    swatches: ['#0D1110', '#151B19', '#2EE59D', '#F5A623'],
  },
  {
    id: 'zine',
    code: '06',
    mode: 'light',
    nameEn: 'Sprint Press Zine',
    nameZh: '独立跑步志',
    shortEn: 'Zine',
    shortZh: '跑步志',
    swatches: ['#FAF7F0', '#0D0D0D', '#FFE600', '#FF3B1D'],
  },
  {
    id: 'nordic',
    code: '07',
    mode: 'light',
    nameEn: 'Nordic Stride',
    nameZh: '北欧瓷白极简',
    shortEn: 'Nordic',
    shortZh: '北欧瓷白',
    swatches: ['#FFFFFF', '#F5F6F8', '#161C24', '#1E40FF'],
  },
  {
    id: 'heritage',
    code: '08',
    mode: 'light',
    nameEn: 'Tracksmith Heritage',
    nameZh: '马拉松俱乐部',
    shortEn: 'Heritage',
    shortZh: '俱乐部',
    swatches: ['#F4EFE6', '#123B2A', '#B8872B', '#1E1B16'],
  },
  {
    id: 'titanium',
    code: '09',
    mode: 'dark',
    nameEn: 'Midnight Titanium Pro',
    nameZh: '暗夜钛金属',
    shortEn: 'Titanium',
    shortZh: '钛金属',
    swatches: ['#0A0C10', '#181E29', '#F2F4F8', '#38BDF8'],
  },
  {
    id: 'ekiden',
    code: '10',
    mode: 'light',
    nameEn: 'Tokyo Ekiden Bento',
    nameZh: '东京驿传 · 便当格',
    shortEn: 'Ekiden',
    shortZh: '东京驿传',
    swatches: ['#F2F3F5', '#FFFFFF', '#E60033', '#009988'],
  },
] as const;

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

  /** Primary brand accent */
  accent: string;
  accentPressed: string;
  accentText: string;
  accentSoft: string;
  accentBorder: string;

  /** Hero card / specialty module colors (LCD bezel on Chrono, Forest Green on Heritage, etc.) */
  heroBg: string;
  heroSurface: string;
  heroText: string;
  heroSubtext: string;
  heroAccent: string;
  heroBorder: string;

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

  /** Dedicated Live Run HUD surface palette (skin-tailored) */
  hudBg: string;
  hudSurface: string;
  hudBorder: string;
  hudTextPrimary: string;
  hudTextSecondary: string;
  hudAccent: string;
  hudAccentFg: string;

  /** Modal backdrop */
  overlay: string;

  /** Tab bar */
  tabBarBg: string;
  tabBarBorder: string;
  tabInactive: string;
  tabActive: string;

  /** Semantic domain palettes (restrained, zero neon-border clutter) */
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

export interface ThemeSurfaceProfile {
  cardStyle: ViewStyle;
  heroCardStyle: ViewStyle;
  subtleWellStyle: ViewStyle;
  cardRadius: number;
  pillRadius: number;
  buttonRadius: number;
  cardBorderWidth: number;
  dockVariant: 'floating' | 'bar';
  hudIsDark: boolean;
  displayFontFamily: string | undefined;
  numericFontFamily: string | undefined;
  numericFontStyle: 'italic' | 'normal';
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

const SERIF_FONT_FAMILY = Platform.select({
  ios: 'Georgia',
  android: 'serif',
  default: 'Georgia, "Times New Roman", "Songti SC", serif',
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

function buildTypography(
  displayFont: string | undefined,
  numericFont: string | undefined,
  numericStyle: 'italic' | 'normal',
): TypographyScale {
  return {
    hudHero: {
      fontFamily: numericFont,
      fontSize: 68,
      lineHeight: 74,
      fontWeight: '900',
      fontStyle: numericStyle,
      letterSpacing: -2.4,
      fontVariant: ['tabular-nums'],
    },
    hudMetric: {
      fontFamily: numericFont,
      fontSize: 32,
      lineHeight: 38,
      fontWeight: '800',
      fontStyle: numericStyle,
      letterSpacing: -0.9,
      fontVariant: ['tabular-nums'],
    },
    hudSubMetric: {
      fontFamily: numericFont,
      fontSize: 20,
      lineHeight: 24,
      fontWeight: '700',
      fontVariant: ['tabular-nums'],
    },
    display: {
      fontFamily: displayFont,
      fontSize: 28,
      lineHeight: 34,
      fontWeight: '800',
      letterSpacing: -0.6,
    },
    h1: {
      fontFamily: displayFont,
      fontSize: 22,
      lineHeight: 28,
      fontWeight: '800',
      letterSpacing: -0.4,
    },
    h2: {
      fontFamily: displayFont,
      fontSize: 17,
      lineHeight: 23,
      fontWeight: '700',
      letterSpacing: -0.2,
    },
    h3: {
      fontFamily: displayFont,
      fontSize: 15,
      lineHeight: 20,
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
      fontWeight: '700',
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
      fontSize: 13,
      lineHeight: 18,
      fontWeight: '700',
      fontVariant: ['tabular-nums'],
    },
    label: {
      fontFamily: SANS_FONT_FAMILY,
      fontSize: 10,
      lineHeight: 14,
      fontWeight: '800',
      letterSpacing: 1.0,
      textTransform: 'uppercase',
    },
  };
}

export const TYPOGRAPHY: TypographyScale = buildTypography(SANS_FONT_FAMILY, MONO_FONT_FAMILY, 'normal');

function makeQuietLightZones(accent: string, good: string): Record<PaceZone, SemanticColorToken> {
  return {
    RECOVERY: { solid: '#64748B', fg: '#475569', bg: 'rgba(100,116,139,0.10)', border: 'transparent' },
    E: { solid: good, fg: good, bg: 'rgba(0,153,136,0.10)', border: 'transparent' },
    M: { solid: '#2563EB', fg: '#1D4ED8', bg: 'rgba(37,99,235,0.10)', border: 'transparent' },
    T: { solid: '#D97706', fg: '#B45309', bg: 'rgba(217,119,6,0.11)', border: 'transparent' },
    I: { solid: accent, fg: accent, bg: 'rgba(230,0,51,0.10)', border: 'transparent' },
    R: { solid: '#9333EA', fg: '#7E22CE', bg: 'rgba(147,51,234,0.10)', border: 'transparent' },
    FREE: { solid: '#64748B', fg: '#475569', bg: 'rgba(100,116,139,0.08)', border: 'transparent' },
  };
}

function makeQuietDarkZones(accent: string, good = '#22C55E'): Record<PaceZone, SemanticColorToken> {
  return {
    RECOVERY: { solid: '#71717A', fg: '#A1A1AA', bg: 'rgba(161,161,170,0.12)', border: 'transparent' },
    E: { solid: good, fg: good, bg: 'rgba(34,197,94,0.14)', border: 'transparent' },
    M: { solid: '#38BDF8', fg: '#7DD3FC', bg: 'rgba(56,189,248,0.14)', border: 'transparent' },
    T: { solid: '#FBBF24', fg: '#FCD34D', bg: 'rgba(251,191,36,0.14)', border: 'transparent' },
    I: { solid: accent, fg: accent, bg: 'rgba(255,255,255,0.10)', border: 'transparent' },
    R: { solid: '#FF3B5C', fg: '#FB7185', bg: 'rgba(255,59,92,0.16)', border: 'transparent' },
    FREE: { solid: '#A1A1AA', fg: '#D4D4D8', bg: 'rgba(161,161,170,0.12)', border: 'transparent' },
  };
}

function makeQuietPhases(isDark: boolean, accent: string, good: string): Record<PhaseType, SemanticColorToken> {
  if (isDark) {
    return {
      base: { solid: good, fg: good, bg: 'rgba(34,197,94,0.14)', border: 'transparent' },
      build: { solid: '#38BDF8', fg: '#7DD3FC', bg: 'rgba(56,189,248,0.14)', border: 'transparent' },
      peak: { solid: accent, fg: accent, bg: 'rgba(255,255,255,0.10)', border: 'transparent' },
      taper: { solid: '#FBBF24', fg: '#FCD34D', bg: 'rgba(251,191,36,0.14)', border: 'transparent' },
      recovery: { solid: '#A1A1AA', fg: '#D4D4D8', bg: 'rgba(161,161,170,0.12)', border: 'transparent' },
    };
  }
  return {
    base: { solid: good, fg: good, bg: 'rgba(0,153,136,0.10)', border: 'transparent' },
    build: { solid: '#2563EB', fg: '#1D4ED8', bg: 'rgba(37,99,235,0.10)', border: 'transparent' },
    peak: { solid: accent, fg: accent, bg: 'rgba(230,0,51,0.10)', border: 'transparent' },
    taper: { solid: '#B45309', fg: '#B45309', bg: 'rgba(217,119,6,0.11)', border: 'transparent' },
    recovery: { solid: '#64748B', fg: '#475569', bg: 'rgba(100,116,139,0.10)', border: 'transparent' },
  };
}

function makeHrZones(isDark: boolean): Record<HrZone, SemanticColorToken> {
  return {
    Z1: { solid: '#94A3B8', fg: isDark ? '#CBD5E1' : '#475569', bg: 'rgba(148,163,184,0.14)', border: 'transparent' },
    Z2: { solid: '#10B981', fg: isDark ? '#34D399' : '#047857', bg: 'rgba(16,185,129,0.14)', border: 'transparent' },
    Z3: { solid: '#0EA5E9', fg: isDark ? '#38BDF8' : '#0369A1', bg: 'rgba(14,165,233,0.14)', border: 'transparent' },
    Z4: { solid: '#F59E0B', fg: isDark ? '#FBBF24' : '#B45309', bg: 'rgba(245,158,11,0.15)', border: 'transparent' },
    Z5: { solid: '#EF4444', fg: isDark ? '#F87171' : '#B91C1C', bg: 'rgba(239,68,68,0.15)', border: 'transparent' },
  };
}

export interface ThemeShadows {
  card: ViewStyle;
  elevated: ViewStyle;
  accentGlow: ViewStyle;
}

export interface ThemeTokens {
  skinId: ThemeSkinId;
  mode: ThemeMode;
  colors: ThemeColors;
  surface: ThemeSurfaceProfile;
  spacing: typeof SPACING;
  radius: typeof RADIUS;
  typography: TypographyScale;
  shadows: ThemeShadows;
}

function makeSoftShadow(opacity: number, radius = 10, y = 2): ViewStyle {
  return Platform.select({
    web: { boxShadow: `0 ${y}px ${radius}px rgba(15, 23, 42, ${opacity})` } as ViewStyle,
    default: {
      shadowColor: '#0F172A',
      shadowOffset: { width: 0, height: y },
      shadowOpacity: opacity,
      shadowRadius: radius,
      elevation: opacity > 0.08 ? 4 : 1,
    },
  });
}

const BRUTALIST_SHADOW: ViewStyle = Platform.select({
  web: { boxShadow: '3px 3px 0px #0D0D0D' } as ViewStyle,
  default: {
    shadowColor: '#0D0D0D',
    shadowOffset: { width: 3, height: 3 },
    shadowOpacity: 1,
    shadowRadius: 0,
    elevation: 4,
  },
});

// ============================================================================
// 01 — SWISS TRACK & PAPER (Strava Editorial / Dieter Rams / Daylight Clarity)
// ============================================================================
const SWISS_COLORS: ThemeColors = {
  mode: 'light',
  bg: '#F6F5F0',
  surface: '#FFFFFF',
  surfaceElevated: '#FFFFFF',
  surfaceMuted: '#ECEAE3',
  border: '#E3E0D8',
  borderStrong: '#CBC7BC',
  textPrimary: '#121212',
  textSecondary: '#66645E',
  textMuted: '#9B9890',
  textInverse: '#FFFFFF',
  accent: '#FF4500',
  accentPressed: '#DC3B00',
  accentText: '#FFFFFF',
  accentSoft: 'rgba(255, 69, 0, 0.09)',
  accentBorder: 'rgba(255, 69, 0, 0.25)',
  heroBg: '#FFFFFF',
  heroSurface: '#ECEAE3',
  heroText: '#121212',
  heroSubtext: '#66645E',
  heroAccent: '#FF4500',
  heroBorder: '#E3E0D8',
  emerald: '#0E9F6E',
  emeraldSoft: 'rgba(14, 159, 110, 0.11)',
  sky: '#0284C7',
  skySoft: 'rgba(2, 132, 199, 0.10)',
  amber: '#D97706',
  amberSoft: 'rgba(217, 119, 6, 0.12)',
  danger: '#DC2626',
  dangerSoft: 'rgba(220, 38, 38, 0.11)',
  purple: '#7C3AED',
  purpleSoft: 'rgba(124, 58, 237, 0.10)',
  success: '#0E9F6E',
  warning: '#D97706',
  info: '#0284C7',
  hudBg: '#F6F5F0',
  hudSurface: '#FFFFFF',
  hudBorder: '#E3E0D8',
  hudTextPrimary: '#121212',
  hudTextSecondary: '#66645E',
  hudAccent: '#FF4500',
  hudAccentFg: '#FFFFFF',
  overlay: 'rgba(18, 18, 18, 0.50)',
  tabBarBg: '#FFFFFF',
  tabBarBorder: '#E3E0D8',
  tabInactive: '#9B9890',
  tabActive: '#FF4500',
  paceZones: makeQuietLightZones('#FF4500', '#0E9F6E'),
  phases: makeQuietPhases(false, '#FF4500', '#0E9F6E'),
  hrZones: makeHrZones(false),
  charts: {
    ctl: '#121212',
    atl: '#FF4500',
    tsbPositive: '#0E9F6E',
    tsbNegative: '#DC2626',
    routeStroke: '#FF4500',
    routeGlow: 'rgba(255, 69, 0, 0.18)',
    elevationFill: 'rgba(14, 159, 110, 0.14)',
    elevationStroke: '#0E9F6E',
    hrLine: '#DC2626',
    paceLine: '#121212',
    gapLine: '#0E9F6E',
    gridLine: 'rgba(18, 18, 18, 0.07)',
  },
};

const SWISS_THEME: ThemeTokens = {
  skinId: 'swiss',
  mode: 'light',
  colors: SWISS_COLORS,
  surface: {
    cardStyle: {
      backgroundColor: '#FFFFFF',
      borderRadius: 14,
      borderWidth: 1,
      borderColor: '#E3E0D8',
    },
    heroCardStyle: {
      backgroundColor: '#FFFFFF',
      borderRadius: 14,
      borderWidth: 1,
      borderColor: '#E3E0D8',
    },
    subtleWellStyle: {
      backgroundColor: '#ECEAE3',
      borderRadius: 10,
    },
    cardRadius: 14,
    pillRadius: 9999,
    buttonRadius: 12,
    cardBorderWidth: 1,
    dockVariant: 'bar',
    hudIsDark: false,
    displayFontFamily: SANS_FONT_FAMILY,
    numericFontFamily: SANS_FONT_FAMILY,
    numericFontStyle: 'normal',
  },
  spacing: SPACING,
  radius: RADIUS,
  typography: buildTypography(SANS_FONT_FAMILY, SANS_FONT_FAMILY, 'normal'),
  shadows: {
    card: {},
    elevated: makeSoftShadow(0.08, 16, 4),
    accentGlow: makeSoftShadow(0.14, 12, 3),
  },
};

// ============================================================================
// 02 — CARBON SPEED OLED (Nike Run Club / Apple Fitness+ / Borderless Dark)
// ============================================================================
const VOLT_COLORS: ThemeColors = {
  mode: 'dark',
  bg: '#000000',
  surface: '#141417',
  surfaceElevated: '#1E1E24',
  surfaceMuted: '#1E1E24',
  border: 'rgba(255, 255, 255, 0.08)',
  borderStrong: 'rgba(255, 255, 255, 0.16)',
  textPrimary: '#FFFFFF',
  textSecondary: '#A1A1AA',
  textMuted: '#71717A',
  textInverse: '#09090B',
  accent: '#CCFF00',
  accentPressed: '#B8E600',
  accentText: '#09090B',
  accentSoft: 'rgba(204, 255, 0, 0.14)',
  accentBorder: 'rgba(204, 255, 0, 0.35)',
  heroBg: '#141417',
  heroSurface: '#1E1E24',
  heroText: '#FFFFFF',
  heroSubtext: '#A1A1AA',
  heroAccent: '#CCFF00',
  heroBorder: 'transparent',
  emerald: '#22C55E',
  emeraldSoft: 'rgba(34, 197, 94, 0.16)',
  sky: '#38BDF8',
  skySoft: 'rgba(56, 189, 248, 0.16)',
  amber: '#FBBF24',
  amberSoft: 'rgba(251, 191, 36, 0.16)',
  danger: '#FF3B5C',
  dangerSoft: 'rgba(255, 59, 92, 0.18)',
  purple: '#C084FC',
  purpleSoft: 'rgba(192, 132, 252, 0.16)',
  success: '#22C55E',
  warning: '#FBBF24',
  info: '#38BDF8',
  hudBg: '#000000',
  hudSurface: '#141417',
  hudBorder: 'rgba(255, 255, 255, 0.08)',
  hudTextPrimary: '#FFFFFF',
  hudTextSecondary: '#A1A1AA',
  hudAccent: '#CCFF00',
  hudAccentFg: '#09090B',
  overlay: 'rgba(0, 0, 0, 0.80)',
  tabBarBg: '#141417',
  tabBarBorder: 'rgba(255, 255, 255, 0.08)',
  tabInactive: '#71717A',
  tabActive: '#CCFF00',
  paceZones: makeQuietDarkZones('#CCFF00'),
  phases: makeQuietPhases(true, '#CCFF00', '#22C55E'),
  hrZones: makeHrZones(true),
  charts: {
    ctl: '#38BDF8',
    atl: '#CCFF00',
    tsbPositive: '#22C55E',
    tsbNegative: '#FF3B5C',
    routeStroke: '#CCFF00',
    routeGlow: 'rgba(204, 255, 0, 0.22)',
    elevationFill: 'rgba(204, 255, 0, 0.14)',
    elevationStroke: '#CCFF00',
    hrLine: '#FF3B5C',
    paceLine: '#38BDF8',
    gapLine: '#CCFF00',
    gridLine: 'rgba(255, 255, 255, 0.08)',
  },
};

const VOLT_THEME: ThemeTokens = {
  skinId: 'volt',
  mode: 'dark',
  colors: VOLT_COLORS,
  surface: {
    cardStyle: {
      backgroundColor: '#141417',
      borderRadius: 20,
      borderWidth: 0,
    },
    heroCardStyle: {
      backgroundColor: '#141417',
      borderRadius: 22,
      borderWidth: 0,
    },
    subtleWellStyle: {
      backgroundColor: '#1E1E24',
      borderRadius: 14,
    },
    cardRadius: 20,
    pillRadius: 9999,
    buttonRadius: 16,
    cardBorderWidth: 0,
    dockVariant: 'floating',
    hudIsDark: true,
    displayFontFamily: SANS_FONT_FAMILY,
    numericFontFamily: SANS_FONT_FAMILY,
    numericFontStyle: 'italic',
  },
  spacing: SPACING,
  radius: RADIUS,
  typography: buildTypography(SANS_FONT_FAMILY, SANS_FONT_FAMILY, 'italic'),
  shadows: {
    card: {},
    elevated: makeSoftShadow(0.45, 22, 8),
    accentGlow: makeSoftShadow(0.30, 18, 4),
  },
};

// ============================================================================
// 03 — FIELD CHRONO HARDWARE (Teenage Engineering / Coros / Recessed LCD)
// ============================================================================
const CHRONO_COLORS: ThemeColors = {
  mode: 'light',
  bg: '#E9E7E0',
  surface: '#F4F3EE',
  surfaceElevated: '#FAF9F5',
  surfaceMuted: '#DDDAD0',
  border: '#CFCBC0',
  borderStrong: '#B5B0A3',
  textPrimary: '#161719',
  textSecondary: '#5B5D60',
  textMuted: '#848689',
  textInverse: '#F2F4EF',
  accent: '#FF4F00',
  accentPressed: '#DB4400',
  accentText: '#FFFFFF',
  accentSoft: 'rgba(255, 79, 0, 0.11)',
  accentBorder: 'rgba(255, 79, 0, 0.30)',
  heroBg: '#181A1C',
  heroSurface: '#23262A',
  heroText: '#F2F4EF',
  heroSubtext: '#9EA3AB',
  heroAccent: '#FF4F00',
  heroBorder: '#2C3036',
  emerald: '#008F7A',
  emeraldSoft: 'rgba(0, 143, 122, 0.12)',
  sky: '#0E7490',
  skySoft: 'rgba(14, 116, 144, 0.11)',
  amber: '#C97A00',
  amberSoft: 'rgba(201, 122, 0, 0.12)',
  danger: '#D92D20',
  dangerSoft: 'rgba(217, 45, 32, 0.11)',
  purple: '#6D28D9',
  purpleSoft: 'rgba(109, 40, 217, 0.10)',
  success: '#008F7A',
  warning: '#C97A00',
  info: '#0E7490',
  hudBg: '#181A1C',
  hudSurface: '#23262A',
  hudBorder: 'rgba(255, 255, 255, 0.10)',
  hudTextPrimary: '#F2F4EF',
  hudTextSecondary: '#9EA3AB',
  hudAccent: '#FF4F00',
  hudAccentFg: '#FFFFFF',
  overlay: 'rgba(22, 23, 25, 0.60)',
  tabBarBg: '#F4F3EE',
  tabBarBorder: '#CFCBC0',
  tabInactive: '#7A7C80',
  tabActive: '#FF4F00',
  paceZones: makeQuietLightZones('#FF4F00', '#008F7A'),
  phases: makeQuietPhases(false, '#FF4F00', '#008F7A'),
  hrZones: makeHrZones(false),
  charts: {
    ctl: '#008F7A',
    atl: '#FF4F00',
    tsbPositive: '#008F7A',
    tsbNegative: '#D92D20',
    routeStroke: '#FF4F00',
    routeGlow: 'rgba(255, 79, 0, 0.20)',
    elevationFill: 'rgba(0, 143, 122, 0.14)',
    elevationStroke: '#008F7A',
    hrLine: '#D92D20',
    paceLine: '#0E7490',
    gapLine: '#008F7A',
    gridLine: 'rgba(22, 23, 25, 0.09)',
  },
};

const CHRONO_THEME: ThemeTokens = {
  skinId: 'chrono',
  mode: 'light',
  colors: CHRONO_COLORS,
  surface: {
    cardStyle: {
      backgroundColor: '#F4F3EE',
      borderRadius: 8,
      borderWidth: 1,
      borderColor: '#CFCBC0',
    },
    heroCardStyle: {
      backgroundColor: '#181A1C',
      borderRadius: 10,
      borderWidth: 1,
      borderColor: '#2C3036',
    },
    subtleWellStyle: {
      backgroundColor: '#DDDAD0',
      borderRadius: 6,
    },
    cardRadius: 8,
    pillRadius: 6,
    buttonRadius: 6,
    cardBorderWidth: 1,
    dockVariant: 'bar',
    hudIsDark: true,
    displayFontFamily: SANS_FONT_FAMILY,
    numericFontFamily: MONO_FONT_FAMILY,
    numericFontStyle: 'normal',
  },
  spacing: SPACING,
  radius: RADIUS,
  typography: buildTypography(SANS_FONT_FAMILY, MONO_FONT_FAMILY, 'normal'),
  shadows: {
    card: {},
    elevated: makeSoftShadow(0.14, 14, 4),
    accentGlow: makeSoftShadow(0.18, 10, 2),
  },
};

// ============================================================================
// 04 — AERO SOFT SPATIAL (Apple Health / Gentler Streak / Diffused Squircles)
// ============================================================================
const AERO_COLORS: ThemeColors = {
  mode: 'light',
  bg: '#F2F4F9',
  surface: '#FFFFFF',
  surfaceElevated: '#FFFFFF',
  surfaceMuted: '#E6EBF5',
  border: 'rgba(15, 23, 42, 0.07)',
  borderStrong: 'rgba(15, 23, 42, 0.14)',
  textPrimary: '#0F172A',
  textSecondary: '#5A677D',
  textMuted: '#8D99AE',
  textInverse: '#FFFFFF',
  accent: '#0066FF',
  accentPressed: '#0052CC',
  accentText: '#FFFFFF',
  accentSoft: 'rgba(0, 102, 255, 0.10)',
  accentBorder: 'rgba(0, 102, 255, 0.24)',
  heroBg: '#FFFFFF',
  heroSurface: '#E6EBF5',
  heroText: '#0F172A',
  heroSubtext: '#5A677D',
  heroAccent: '#0066FF',
  heroBorder: 'transparent',
  emerald: '#00B884',
  emeraldSoft: 'rgba(0, 184, 132, 0.12)',
  sky: '#0066FF',
  skySoft: 'rgba(0, 102, 255, 0.10)',
  amber: '#F59E0B',
  amberSoft: 'rgba(245, 158, 11, 0.13)',
  danger: '#FF3B30',
  dangerSoft: 'rgba(255, 59, 48, 0.11)',
  purple: '#7C3AED',
  purpleSoft: 'rgba(124, 58, 237, 0.10)',
  success: '#00B884',
  warning: '#F59E0B',
  info: '#0066FF',
  hudBg: '#F2F4F9',
  hudSurface: '#FFFFFF',
  hudBorder: 'rgba(15, 23, 42, 0.08)',
  hudTextPrimary: '#0F172A',
  hudTextSecondary: '#5A677D',
  hudAccent: '#0066FF',
  hudAccentFg: '#FFFFFF',
  overlay: 'rgba(15, 23, 42, 0.44)',
  tabBarBg: '#FFFFFF',
  tabBarBorder: 'rgba(15, 23, 42, 0.06)',
  tabInactive: '#8D99AE',
  tabActive: '#0066FF',
  paceZones: makeQuietLightZones('#0066FF', '#00B884'),
  phases: makeQuietPhases(false, '#0066FF', '#00B884'),
  hrZones: makeHrZones(false),
  charts: {
    ctl: '#0066FF',
    atl: '#FF5E3A',
    tsbPositive: '#00B884',
    tsbNegative: '#FF3B30',
    routeStroke: '#0066FF',
    routeGlow: 'rgba(0, 102, 255, 0.18)',
    elevationFill: 'rgba(0, 184, 132, 0.15)',
    elevationStroke: '#00B884',
    hrLine: '#FF3B30',
    paceLine: '#0066FF',
    gapLine: '#00B884',
    gridLine: 'rgba(15, 23, 42, 0.06)',
  },
};

const AERO_THEME: ThemeTokens = {
  skinId: 'aero',
  mode: 'light',
  colors: AERO_COLORS,
  surface: {
    cardStyle: {
      backgroundColor: '#FFFFFF',
      borderRadius: 24,
      borderWidth: 0,
      ...makeSoftShadow(0.07, 18, 4),
    },
    heroCardStyle: {
      backgroundColor: '#FFFFFF',
      borderRadius: 26,
      borderWidth: 0,
      ...makeSoftShadow(0.08, 22, 6),
    },
    subtleWellStyle: {
      backgroundColor: '#E6EBF5',
      borderRadius: 16,
    },
    cardRadius: 24,
    pillRadius: 9999,
    buttonRadius: 16,
    cardBorderWidth: 0,
    dockVariant: 'floating',
    hudIsDark: false,
    displayFontFamily: SANS_FONT_FAMILY,
    numericFontFamily: SANS_FONT_FAMILY,
    numericFontStyle: 'normal',
  },
  spacing: SPACING,
  radius: RADIUS,
  typography: buildTypography(SANS_FONT_FAMILY, SANS_FONT_FAMILY, 'normal'),
  shadows: {
    card: makeSoftShadow(0.07, 18, 4),
    elevated: makeSoftShadow(0.12, 24, 8),
    accentGlow: makeSoftShadow(0.18, 16, 4),
  },
};

// ============================================================================
// 05 — ALPINE TOPO SLATE (Suunto / Garmin Epix / Arc'teryx Rugged Dark)
// ============================================================================
const ALPINE_COLORS: ThemeColors = {
  mode: 'dark',
  bg: '#0D1110',
  surface: '#151B19',
  surfaceElevated: '#1E2724',
  surfaceMuted: '#1E2724',
  border: 'rgba(242, 241, 236, 0.08)',
  borderStrong: 'rgba(242, 241, 236, 0.16)',
  textPrimary: '#F2F1EC',
  textSecondary: '#95A39D',
  textMuted: '#62706A',
  textInverse: '#071A12',
  accent: '#2EE59D',
  accentPressed: '#22C785',
  accentText: '#071A12',
  accentSoft: 'rgba(46, 229, 157, 0.13)',
  accentBorder: 'rgba(46, 229, 157, 0.30)',
  heroBg: '#151B19',
  heroSurface: '#1E2724',
  heroText: '#F2F1EC',
  heroSubtext: '#95A39D',
  heroAccent: '#2EE59D',
  heroBorder: 'rgba(242, 241, 236, 0.08)',
  emerald: '#2EE59D',
  emeraldSoft: 'rgba(46, 229, 157, 0.14)',
  sky: '#5EEAD4',
  skySoft: 'rgba(94, 234, 212, 0.13)',
  amber: '#F5A623',
  amberSoft: 'rgba(245, 166, 35, 0.15)',
  danger: '#F96255',
  dangerSoft: 'rgba(249, 98, 85, 0.16)',
  purple: '#A78BFA',
  purpleSoft: 'rgba(167, 139, 250, 0.14)',
  success: '#2EE59D',
  warning: '#F5A623',
  info: '#5EEAD4',
  hudBg: '#0D1110',
  hudSurface: '#151B19',
  hudBorder: 'rgba(242, 241, 236, 0.09)',
  hudTextPrimary: '#F2F1EC',
  hudTextSecondary: '#95A39D',
  hudAccent: '#2EE59D',
  hudAccentFg: '#071A12',
  overlay: 'rgba(6, 9, 8, 0.78)',
  tabBarBg: '#151B19',
  tabBarBorder: 'rgba(242, 241, 236, 0.08)',
  tabInactive: '#62706A',
  tabActive: '#2EE59D',
  paceZones: makeQuietDarkZones('#2EE59D', '#2EE59D'),
  phases: makeQuietPhases(true, '#2EE59D', '#2EE59D'),
  hrZones: makeHrZones(true),
  charts: {
    ctl: '#2EE59D',
    atl: '#F5A623',
    tsbPositive: '#2EE59D',
    tsbNegative: '#F96255',
    routeStroke: '#2EE59D',
    routeGlow: 'rgba(46, 229, 157, 0.20)',
    elevationFill: 'rgba(46, 229, 157, 0.14)',
    elevationStroke: '#2EE59D',
    hrLine: '#F96255',
    paceLine: '#F5A623',
    gapLine: '#2EE59D',
    gridLine: 'rgba(242, 241, 236, 0.07)',
  },
};

const ALPINE_THEME: ThemeTokens = {
  skinId: 'alpine',
  mode: 'dark',
  colors: ALPINE_COLORS,
  surface: {
    cardStyle: {
      backgroundColor: '#151B19',
      borderRadius: 16,
      borderWidth: 0,
    },
    heroCardStyle: {
      backgroundColor: '#151B19',
      borderRadius: 16,
      borderWidth: 1,
      borderColor: 'rgba(46, 229, 157, 0.18)',
    },
    subtleWellStyle: {
      backgroundColor: '#1E2724',
      borderRadius: 12,
    },
    cardRadius: 16,
    pillRadius: 9999,
    buttonRadius: 12,
    cardBorderWidth: 0,
    dockVariant: 'bar',
    hudIsDark: true,
    displayFontFamily: SANS_FONT_FAMILY,
    numericFontFamily: MONO_FONT_FAMILY,
    numericFontStyle: 'normal',
  },
  spacing: SPACING,
  radius: RADIUS,
  typography: buildTypography(SANS_FONT_FAMILY, MONO_FONT_FAMILY, 'normal'),
  shadows: {
    card: {},
    elevated: makeSoftShadow(0.38, 18, 6),
    accentGlow: makeSoftShadow(0.24, 14, 3),
  },
};

// ============================================================================
// 06 — SPRINT PRESS ZINE (Neo-Brutalist Track Zine / Satisfy Running)
// ============================================================================
const ZINE_COLORS: ThemeColors = {
  mode: 'light',
  bg: '#FAF7F0',
  surface: '#FFFFFF',
  surfaceElevated: '#FFFFFF',
  surfaceMuted: '#EFECE2',
  border: '#0D0D0D',
  borderStrong: '#0D0D0D',
  textPrimary: '#0D0D0D',
  textSecondary: '#4E4D47',
  textMuted: '#7C7A72',
  textInverse: '#FFFFFF',
  accent: '#FF3B1D',
  accentPressed: '#DB2B10',
  accentText: '#FFFFFF',
  accentSoft: '#FFE600',
  accentBorder: '#0D0D0D',
  heroBg: '#FFFFFF',
  heroSurface: '#FFE600',
  heroText: '#0D0D0D',
  heroSubtext: '#4E4D47',
  heroAccent: '#FF3B1D',
  heroBorder: '#0D0D0D',
  emerald: '#0F8A5F',
  emeraldSoft: 'rgba(15, 138, 95, 0.14)',
  sky: '#1D4ED8',
  skySoft: 'rgba(29, 78, 216, 0.12)',
  amber: '#D97706',
  amberSoft: '#FFE600',
  danger: '#E11D48',
  dangerSoft: 'rgba(225, 29, 72, 0.14)',
  purple: '#7E22CE',
  purpleSoft: 'rgba(126, 34, 206, 0.12)',
  success: '#0F8A5F',
  warning: '#D97706',
  info: '#1D4ED8',
  hudBg: '#FAF7F0',
  hudSurface: '#FFFFFF',
  hudBorder: '#0D0D0D',
  hudTextPrimary: '#0D0D0D',
  hudTextSecondary: '#4E4D47',
  hudAccent: '#FF3B1D',
  hudAccentFg: '#FFFFFF',
  overlay: 'rgba(13, 13, 13, 0.65)',
  tabBarBg: '#FFFFFF',
  tabBarBorder: '#0D0D0D',
  tabInactive: '#6B6961',
  tabActive: '#FF3B1D',
  paceZones: makeQuietLightZones('#FF3B1D', '#0F8A5F'),
  phases: makeQuietPhases(false, '#FF3B1D', '#0F8A5F'),
  hrZones: makeHrZones(false),
  charts: {
    ctl: '#0D0D0D',
    atl: '#FF3B1D',
    tsbPositive: '#0F8A5F',
    tsbNegative: '#FF3B1D',
    routeStroke: '#FF3B1D',
    routeGlow: 'rgba(255, 59, 29, 0.20)',
    elevationFill: 'rgba(255, 230, 0, 0.35)',
    elevationStroke: '#0D0D0D',
    hrLine: '#FF3B1D',
    paceLine: '#0D0D0D',
    gapLine: '#0F8A5F',
    gridLine: 'rgba(13, 13, 13, 0.12)',
  },
};

const ZINE_THEME: ThemeTokens = {
  skinId: 'zine',
  mode: 'light',
  colors: ZINE_COLORS,
  surface: {
    cardStyle: {
      backgroundColor: '#FFFFFF',
      borderRadius: 6,
      borderWidth: 2,
      borderColor: '#0D0D0D',
      ...BRUTALIST_SHADOW,
    },
    heroCardStyle: {
      backgroundColor: '#FFFFFF',
      borderRadius: 6,
      borderWidth: 2,
      borderColor: '#0D0D0D',
      ...BRUTALIST_SHADOW,
    },
    subtleWellStyle: {
      backgroundColor: '#EFECE2',
      borderRadius: 4,
      borderWidth: 1,
      borderColor: 'rgba(13, 13, 13, 0.22)',
    },
    cardRadius: 6,
    pillRadius: 4,
    buttonRadius: 6,
    cardBorderWidth: 2,
    dockVariant: 'bar',
    hudIsDark: false,
    displayFontFamily: SANS_FONT_FAMILY,
    numericFontFamily: MONO_FONT_FAMILY,
    numericFontStyle: 'normal',
  },
  spacing: SPACING,
  radius: RADIUS,
  typography: buildTypography(SANS_FONT_FAMILY, MONO_FONT_FAMILY, 'normal'),
  shadows: {
    card: BRUTALIST_SHADOW,
    elevated: BRUTALIST_SHADOW,
    accentGlow: BRUTALIST_SHADOW,
  },
};

// ============================================================================
// 07 — NORDIC STRIDE (Pure Porcelain + Recessed Soft Gray Wells + Klein Blue)
// ============================================================================
const NORDIC_COLORS: ThemeColors = {
  mode: 'light',
  bg: '#FFFFFF',
  surface: '#F5F6F8',
  surfaceElevated: '#FFFFFF',
  surfaceMuted: '#EAECEF',
  border: '#E5E8EE',
  borderStrong: '#CFD5E0',
  textPrimary: '#161C24',
  textSecondary: '#5B6675',
  textMuted: '#8E98A8',
  textInverse: '#FFFFFF',
  accent: '#1E40FF',
  accentPressed: '#1633D6',
  accentText: '#FFFFFF',
  accentSoft: 'rgba(30, 64, 255, 0.08)',
  accentBorder: 'rgba(30, 64, 255, 0.22)',
  heroBg: '#F5F6F8',
  heroSurface: '#EAECEF',
  heroText: '#161C24',
  heroSubtext: '#5B6675',
  heroAccent: '#1E40FF',
  heroBorder: 'transparent',
  emerald: '#0D9488',
  emeraldSoft: 'rgba(13, 148, 136, 0.10)',
  sky: '#1E40FF',
  skySoft: 'rgba(30, 64, 255, 0.08)',
  amber: '#D97706',
  amberSoft: 'rgba(217, 119, 6, 0.11)',
  danger: '#E11D48',
  dangerSoft: 'rgba(225, 29, 72, 0.10)',
  purple: '#6D28D9',
  purpleSoft: 'rgba(109, 40, 217, 0.09)',
  success: '#0D9488',
  warning: '#D97706',
  info: '#1E40FF',
  hudBg: '#FFFFFF',
  hudSurface: '#F5F6F8',
  hudBorder: '#E5E8EE',
  hudTextPrimary: '#161C24',
  hudTextSecondary: '#5B6675',
  hudAccent: '#1E40FF',
  hudAccentFg: '#FFFFFF',
  overlay: 'rgba(22, 28, 36, 0.45)',
  tabBarBg: '#FFFFFF',
  tabBarBorder: '#E5E8EE',
  tabInactive: '#8E98A8',
  tabActive: '#1E40FF',
  paceZones: makeQuietLightZones('#1E40FF', '#0D9488'),
  phases: makeQuietPhases(false, '#1E40FF', '#0D9488'),
  hrZones: makeHrZones(false),
  charts: {
    ctl: '#1E40FF',
    atl: '#161C24',
    tsbPositive: '#0D9488',
    tsbNegative: '#E11D48',
    routeStroke: '#1E40FF',
    routeGlow: 'rgba(30, 64, 255, 0.15)',
    elevationFill: 'rgba(13, 148, 136, 0.12)',
    elevationStroke: '#0D9488',
    hrLine: '#E11D48',
    paceLine: '#1E40FF',
    gapLine: '#0D9488',
    gridLine: 'rgba(22, 28, 36, 0.06)',
  },
};

const NORDIC_THEME: ThemeTokens = {
  skinId: 'nordic',
  mode: 'light',
  colors: NORDIC_COLORS,
  surface: {
    cardStyle: {
      backgroundColor: '#F5F6F8',
      borderRadius: 16,
      borderWidth: 0,
    },
    heroCardStyle: {
      backgroundColor: '#F5F6F8',
      borderRadius: 18,
      borderWidth: 0,
    },
    subtleWellStyle: {
      backgroundColor: '#EAECEF',
      borderRadius: 12,
    },
    cardRadius: 16,
    pillRadius: 9999,
    buttonRadius: 12,
    cardBorderWidth: 0,
    dockVariant: 'bar',
    hudIsDark: false,
    displayFontFamily: SANS_FONT_FAMILY,
    numericFontFamily: SANS_FONT_FAMILY,
    numericFontStyle: 'normal',
  },
  spacing: SPACING,
  radius: RADIUS,
  typography: buildTypography(SANS_FONT_FAMILY, SANS_FONT_FAMILY, 'normal'),
  shadows: {
    card: {},
    elevated: makeSoftShadow(0.06, 14, 4),
    accentGlow: makeSoftShadow(0.12, 12, 3),
  },
};

// ============================================================================
// 08 — TRACKSMITH HERITAGE (Linen Ivory, Racing Green Club Hero & Gold)
// ============================================================================
const HERITAGE_COLORS: ThemeColors = {
  mode: 'light',
  bg: '#F4EFE6',
  surface: '#FBF9F4',
  surfaceElevated: '#FFFFFF',
  surfaceMuted: '#E8E1D3',
  border: '#DDD4C3',
  borderStrong: '#C6B9A2',
  textPrimary: '#1E1B16',
  textSecondary: '#625B4E',
  textMuted: '#8E8575',
  textInverse: '#F7F3EA',
  accent: '#123B2A',
  accentPressed: '#0D2B1F',
  accentText: '#F7F3EA',
  accentSoft: 'rgba(18, 59, 42, 0.09)',
  accentBorder: 'rgba(18, 59, 42, 0.25)',
  heroBg: '#123B2A',
  heroSurface: 'rgba(247, 243, 234, 0.12)',
  heroText: '#F7F3EA',
  heroSubtext: 'rgba(247, 243, 234, 0.72)',
  heroAccent: '#E3BD6B',
  heroBorder: 'rgba(247, 243, 234, 0.16)',
  emerald: '#166534',
  emeraldSoft: 'rgba(22, 101, 52, 0.11)',
  sky: '#1E4E68',
  skySoft: 'rgba(30, 78, 104, 0.10)',
  amber: '#B8872B',
  amberSoft: 'rgba(184, 135, 43, 0.14)',
  danger: '#B91C1C',
  dangerSoft: 'rgba(185, 28, 28, 0.11)',
  purple: '#6B21A8',
  purpleSoft: 'rgba(107, 33, 168, 0.10)',
  success: '#166534',
  warning: '#B8872B',
  info: '#1E4E68',
  hudBg: '#123B2A',
  hudSurface: 'rgba(247, 243, 234, 0.10)',
  hudBorder: 'rgba(247, 243, 234, 0.16)',
  hudTextPrimary: '#F7F3EA',
  hudTextSecondary: 'rgba(247, 243, 234, 0.72)',
  hudAccent: '#E3BD6B',
  hudAccentFg: '#123B2A',
  overlay: 'rgba(30, 27, 22, 0.58)',
  tabBarBg: '#FBF9F4',
  tabBarBorder: '#DDD4C3',
  tabInactive: '#8E8575',
  tabActive: '#123B2A',
  paceZones: makeQuietLightZones('#123B2A', '#166534'),
  phases: makeQuietPhases(false, '#123B2A', '#166534'),
  hrZones: makeHrZones(false),
  charts: {
    ctl: '#123B2A',
    atl: '#B8872B',
    tsbPositive: '#166534',
    tsbNegative: '#B91C1C',
    routeStroke: '#123B2A',
    routeGlow: 'rgba(18, 59, 42, 0.18)',
    elevationFill: 'rgba(184, 135, 43, 0.16)',
    elevationStroke: '#B8872B',
    hrLine: '#B91C1C',
    paceLine: '#123B2A',
    gapLine: '#166534',
    gridLine: 'rgba(30, 27, 22, 0.08)',
  },
};

const HERITAGE_THEME: ThemeTokens = {
  skinId: 'heritage',
  mode: 'light',
  colors: HERITAGE_COLORS,
  surface: {
    cardStyle: {
      backgroundColor: '#FBF9F4',
      borderRadius: 10,
      borderWidth: 1,
      borderColor: '#DDD4C3',
    },
    heroCardStyle: {
      backgroundColor: '#123B2A',
      borderRadius: 12,
      borderWidth: 0,
    },
    subtleWellStyle: {
      backgroundColor: '#E8E1D3',
      borderRadius: 8,
    },
    cardRadius: 10,
    pillRadius: 9999,
    buttonRadius: 10,
    cardBorderWidth: 1,
    dockVariant: 'bar',
    hudIsDark: true,
    displayFontFamily: SERIF_FONT_FAMILY,
    numericFontFamily: SANS_FONT_FAMILY,
    numericFontStyle: 'normal',
  },
  spacing: SPACING,
  radius: RADIUS,
  typography: buildTypography(SERIF_FONT_FAMILY, SANS_FONT_FAMILY, 'normal'),
  shadows: {
    card: makeSoftShadow(0.04, 8, 1),
    elevated: makeSoftShadow(0.12, 16, 4),
    accentGlow: makeSoftShadow(0.16, 12, 3),
  },
};

// ============================================================================
// 09 — MIDNIGHT TITANIUM PRO (Linear Dark / Apple Watch Ultra Specular Metal)
// ============================================================================
const TITANIUM_COLORS: ThemeColors = {
  mode: 'dark',
  bg: '#0A0C10',
  surface: '#131720',
  surfaceElevated: '#1B212E',
  surfaceMuted: '#1B212E',
  border: 'rgba(255, 255, 255, 0.09)',
  borderStrong: 'rgba(255, 255, 255, 0.18)',
  textPrimary: '#F2F4F8',
  textSecondary: '#8E97A8',
  textMuted: '#5C6577',
  textInverse: '#041520',
  accent: '#38BDF8',
  accentPressed: '#0EA5E9',
  accentText: '#041520',
  accentSoft: 'rgba(56, 189, 248, 0.13)',
  accentBorder: 'rgba(56, 189, 248, 0.30)',
  heroBg: '#131720',
  heroSurface: '#1B212E',
  heroText: '#F2F4F8',
  heroSubtext: '#8E97A8',
  heroAccent: '#38BDF8',
  heroBorder: 'rgba(255, 255, 255, 0.14)',
  emerald: '#34D399',
  emeraldSoft: 'rgba(52, 211, 153, 0.14)',
  sky: '#38BDF8',
  skySoft: 'rgba(56, 189, 248, 0.14)',
  amber: '#FBBF24',
  amberSoft: 'rgba(251, 191, 36, 0.14)',
  danger: '#FB7185',
  dangerSoft: 'rgba(251, 113, 133, 0.16)',
  purple: '#C084FC',
  purpleSoft: 'rgba(192, 132, 252, 0.14)',
  success: '#34D399',
  warning: '#FBBF24',
  info: '#38BDF8',
  hudBg: '#0A0C10',
  hudSurface: '#131720',
  hudBorder: 'rgba(255, 255, 255, 0.10)',
  hudTextPrimary: '#F2F4F8',
  hudTextSecondary: '#8E97A8',
  hudAccent: '#38BDF8',
  hudAccentFg: '#041520',
  overlay: 'rgba(5, 7, 10, 0.80)',
  tabBarBg: '#131720',
  tabBarBorder: 'rgba(255, 255, 255, 0.10)',
  tabInactive: '#5C6577',
  tabActive: '#38BDF8',
  paceZones: makeQuietDarkZones('#38BDF8', '#34D399'),
  phases: makeQuietPhases(true, '#38BDF8', '#34D399'),
  hrZones: makeHrZones(true),
  charts: {
    ctl: '#38BDF8',
    atl: '#FBBF24',
    tsbPositive: '#34D399',
    tsbNegative: '#FB7185',
    routeStroke: '#38BDF8',
    routeGlow: 'rgba(56, 189, 248, 0.22)',
    elevationFill: 'rgba(56, 189, 248, 0.14)',
    elevationStroke: '#38BDF8',
    hrLine: '#FB7185',
    paceLine: '#38BDF8',
    gapLine: '#34D399',
    gridLine: 'rgba(255, 255, 255, 0.08)',
  },
};

const TITANIUM_THEME: ThemeTokens = {
  skinId: 'titanium',
  mode: 'dark',
  colors: TITANIUM_COLORS,
  surface: {
    cardStyle: {
      backgroundColor: '#131720',
      borderRadius: 18,
      borderWidth: 1,
      borderColor: 'rgba(255, 255, 255, 0.07)',
      borderTopColor: 'rgba(255, 255, 255, 0.16)',
    },
    heroCardStyle: {
      backgroundColor: '#131720',
      borderRadius: 20,
      borderWidth: 1,
      borderColor: 'rgba(255, 255, 255, 0.08)',
      borderTopColor: 'rgba(255, 255, 255, 0.20)',
    },
    subtleWellStyle: {
      backgroundColor: '#1B212E',
      borderRadius: 12,
    },
    cardRadius: 18,
    pillRadius: 9999,
    buttonRadius: 14,
    cardBorderWidth: 1,
    dockVariant: 'floating',
    hudIsDark: true,
    displayFontFamily: SANS_FONT_FAMILY,
    numericFontFamily: SANS_FONT_FAMILY,
    numericFontStyle: 'normal',
  },
  spacing: SPACING,
  radius: RADIUS,
  typography: buildTypography(SANS_FONT_FAMILY, SANS_FONT_FAMILY, 'normal'),
  shadows: {
    card: makeSoftShadow(0.32, 16, 4),
    elevated: makeSoftShadow(0.45, 24, 8),
    accentGlow: makeSoftShadow(0.28, 18, 4),
  },
};

// ============================================================================
// 10 — TOKYO EKIDEN BENTO (Default — Japanese Sportswear & Timing Rail)
// ============================================================================
const EKIDEN_COLORS: ThemeColors = {
  mode: 'light',
  bg: '#F2F3F5',
  surface: '#FFFFFF',
  surfaceElevated: '#FFFFFF',
  surfaceMuted: '#E6E8EC',
  border: '#E2E5EB',
  borderStrong: '#CBD0DA',
  textPrimary: '#111318',
  textSecondary: '#575D6B',
  textMuted: '#8B92A0',
  textInverse: '#FFFFFF',
  accent: '#E60033',
  accentPressed: '#C4002B',
  accentText: '#FFFFFF',
  accentSoft: 'rgba(230, 0, 51, 0.09)',
  accentBorder: 'rgba(230, 0, 51, 0.25)',
  heroBg: '#FFFFFF',
  heroSurface: '#F2F3F5',
  heroText: '#111318',
  heroSubtext: '#575D6B',
  heroAccent: '#E60033',
  heroBorder: '#E2E5EB',
  emerald: '#009988',
  emeraldSoft: 'rgba(0, 153, 136, 0.11)',
  sky: '#0284C7',
  skySoft: 'rgba(2, 132, 199, 0.10)',
  amber: '#D97706',
  amberSoft: 'rgba(217, 119, 6, 0.12)',
  danger: '#E60033',
  dangerSoft: 'rgba(230, 0, 51, 0.10)',
  purple: '#7C3AED',
  purpleSoft: 'rgba(124, 58, 237, 0.10)',
  success: '#009988',
  warning: '#D97706',
  info: '#0284C7',
  hudBg: '#F2F3F5',
  hudSurface: '#FFFFFF',
  hudBorder: '#E2E5EB',
  hudTextPrimary: '#111318',
  hudTextSecondary: '#575D6B',
  hudAccent: '#E60033',
  hudAccentFg: '#FFFFFF',
  overlay: 'rgba(17, 19, 24, 0.50)',
  tabBarBg: '#FFFFFF',
  tabBarBorder: '#E2E5EB',
  tabInactive: '#8B92A0',
  tabActive: '#E60033',
  paceZones: makeQuietLightZones('#E60033', '#009988'),
  phases: makeQuietPhases(false, '#E60033', '#009988'),
  hrZones: makeHrZones(false),
  charts: {
    ctl: '#009988',
    atl: '#E60033',
    tsbPositive: '#009988',
    tsbNegative: '#E60033',
    routeStroke: '#E60033',
    routeGlow: 'rgba(230, 0, 51, 0.18)',
    elevationFill: 'rgba(0, 153, 136, 0.14)',
    elevationStroke: '#009988',
    hrLine: '#E60033',
    paceLine: '#0284C7',
    gapLine: '#009988',
    gridLine: 'rgba(17, 19, 24, 0.07)',
  },
};

const EKIDEN_THEME: ThemeTokens = {
  skinId: 'ekiden',
  mode: 'light',
  colors: EKIDEN_COLORS,
  surface: {
    cardStyle: {
      backgroundColor: '#FFFFFF',
      borderRadius: 16,
      borderWidth: 0,
      ...makeSoftShadow(0.05, 8, 1),
    },
    heroCardStyle: {
      backgroundColor: '#FFFFFF',
      borderRadius: 16,
      borderWidth: 0,
      ...makeSoftShadow(0.06, 12, 2),
    },
    subtleWellStyle: {
      backgroundColor: '#F2F3F5',
      borderRadius: 12,
    },
    cardRadius: 16,
    pillRadius: 9999,
    buttonRadius: 12,
    cardBorderWidth: 0,
    dockVariant: 'bar',
    hudIsDark: false,
    displayFontFamily: SANS_FONT_FAMILY,
    numericFontFamily: MONO_FONT_FAMILY,
    numericFontStyle: 'normal',
  },
  spacing: SPACING,
  radius: RADIUS,
  typography: buildTypography(SANS_FONT_FAMILY, MONO_FONT_FAMILY, 'normal'),
  shadows: {
    card: makeSoftShadow(0.05, 8, 1),
    elevated: makeSoftShadow(0.10, 18, 6),
    accentGlow: makeSoftShadow(0.16, 14, 4),
  },
};

export const DARK_PACE_ZONES = VOLT_COLORS.paceZones;
export const LIGHT_PACE_ZONES = EKIDEN_COLORS.paceZones;

export const SKIN_THEMES: Record<ThemeSkinId, ThemeTokens> = {
  swiss: SWISS_THEME,
  volt: VOLT_THEME,
  chrono: CHRONO_THEME,
  aero: AERO_THEME,
  alpine: ALPINE_THEME,
  zine: ZINE_THEME,
  nordic: NORDIC_THEME,
  heritage: HERITAGE_THEME,
  titanium: TITANIUM_THEME,
  ekiden: EKIDEN_THEME,
};

export const DARK_THEME: ThemeTokens = VOLT_THEME;
export const LIGHT_THEME: ThemeTokens = EKIDEN_THEME;

export function getSkinTheme(skinId: ThemeSkinId): ThemeTokens {
  return SKIN_THEMES[skinId] ?? EKIDEN_THEME;
}

export function getTheme(mode: ThemeMode): ThemeTokens {
  return mode === 'dark' ? VOLT_THEME : EKIDEN_THEME;
}

export function getPaceZoneToken(zone: PaceZone, mode: ThemeMode = 'light'): SemanticColorToken {
  return mode === 'dark' ? VOLT_COLORS.paceZones[zone] : EKIDEN_COLORS.paceZones[zone];
}

export function getPhaseTypeToken(phase: PhaseType, mode: ThemeMode = 'light'): SemanticColorToken {
  return mode === 'dark' ? VOLT_COLORS.phases[phase] : EKIDEN_COLORS.phases[phase];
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
