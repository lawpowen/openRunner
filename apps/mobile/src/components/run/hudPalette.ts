import { StyleSheet } from 'react-native';
import type { PaceZone } from '@openrunner/core';
import {
  DARK_PACE_ZONES,
  type SemanticColorToken,
  type ThemeTokens,
} from '../../theme/tokens';

export interface HudSemanticPalette {
  isDarkHud: boolean;
  isZine: boolean;
  dividerWidth: number;
  trackBg: string;
  heroActiveColor: string;
  good: string;
  goodSolid: string;
  goodBg: string;
  goodPillFg: string;
  warn: string;
  warnBg: string;
  warnPillFg: string;
  danger: string;
  dangerBg: string;
  dangerPillFg: string;
  info: string;
  infoBg: string;
  infoPillFg: string;
  neutralBg: string;
}

/**
 * Resolves skin-native HUD semantic tokens strictly from `ThemeTokens`
 * so all 10 openRunner skins (01–10) maintain crisp contrast on both
 * daylight HUDs, pure dark HUDs, and hybrid dark-HUD light skins
 * (Chrono LCD, Heritage Racing Green) without hardcoded hex literals.
 */
export function getHudSemanticPalette(theme: ThemeTokens): HudSemanticPalette {
  const { colors, surface, skinId, mode } = theme;
  const isDarkHud = surface.hudIsDark;
  const isHybridDarkHud = isDarkHud && mode === 'light';
  const isZine = skinId === 'zine';
  const isVolt = skinId === 'volt';

  const good = isVolt
    ? colors.hudAccent
    : isHybridDarkHud
      ? DARK_PACE_ZONES.E.fg
      : colors.emerald;

  const goodSolid = isVolt
    ? colors.hudAccent
    : isHybridDarkHud
      ? DARK_PACE_ZONES.E.solid
      : colors.emerald;

  const goodBg = isVolt
    ? colors.accentSoft
    : isHybridDarkHud
      ? DARK_PACE_ZONES.E.bg
      : colors.emeraldSoft;

  const warn = isHybridDarkHud ? DARK_PACE_ZONES.T.fg : colors.amber;
  const warnBg = isHybridDarkHud ? DARK_PACE_ZONES.T.bg : colors.amberSoft;
  const warnPillFg = isZine ? colors.hudTextPrimary : warn;

  const danger = isHybridDarkHud ? DARK_PACE_ZONES.R.fg : colors.danger;
  const dangerBg = isHybridDarkHud ? DARK_PACE_ZONES.R.bg : colors.dangerSoft;

  const info = isHybridDarkHud ? DARK_PACE_ZONES.M.fg : colors.sky;
  const infoBg = isHybridDarkHud ? DARK_PACE_ZONES.M.bg : colors.skySoft;

  return {
    isDarkHud,
    isZine,
    dividerWidth: isZine ? 1.5 : StyleSheet.hairlineWidth,
    trackBg: isDarkHud ? colors.hudSurface : colors.surfaceMuted,
    heroActiveColor: isVolt ? colors.hudAccent : colors.hudTextPrimary,
    good,
    goodSolid,
    goodBg,
    goodPillFg: good,
    warn,
    warnBg,
    warnPillFg,
    danger,
    dangerBg,
    dangerPillFg: danger,
    info,
    infoBg,
    infoPillFg: info,
    neutralBg: colors.hudSurface,
  };
}

export function getHudZoneToken(theme: ThemeTokens, zone: PaceZone): SemanticColorToken {
  const { colors, surface, mode } = theme;
  if (!surface.hudIsDark || mode === 'dark') {
    return colors.paceZones[zone];
  }
  if (zone === 'I') {
    return {
      solid: colors.hudAccent,
      fg: colors.hudAccent,
      bg: colors.hudSurface,
      border: 'transparent',
    };
  }
  return DARK_PACE_ZONES[zone];
}
