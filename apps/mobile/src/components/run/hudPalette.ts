import type { PaceZone } from '@openrunner/core';
import {
  DARK_PACE_ZONES,
  type SemanticColorToken,
  type ThemeTokens,
} from '../../theme/tokens';

export interface HudSemanticPalette {
  isDarkHud: boolean;
  isHybridDarkHud: boolean;
  isZine: boolean;
  isChrono: boolean;
  isHeritage: boolean;
  dividerWidth: number;
  /** Subtle pill & track surface matching HTML `--p-surface-2` (or translucent white on hybrid dark HUDs) */
  pillBg: string;
  trackBg: string;
  /** Soft accent chip background & foreground (e.g. GAP ON, 5x ON) */
  softAccentBg: string;
  softAccentFg: string;
  /** Consistent HUD corner radii following interface-craft-25 ladder (6/8/10/12px) */
  hudButtonRadius: number;
  simPillRadius: number;
  whisperRadius: number;
  statusTagRadius: number;
  /** Hero pace numeral color — ALWAYS crisp hudTextPrimary (never neon volt text) */
  heroActiveColor: string;
  good: string;
  goodSolid: string;
  goodBg: string;
  goodPillFg: string;
  onGoodFg: string;
  warn: string;
  warnBg: string;
  warnPillFg: string;
  onWarnFg: string;
  danger: string;
  dangerBg: string;
  dangerPillFg: string;
  onDangerFg: string;
  info: string;
  infoBg: string;
  infoPillFg: string;
  neutralBg: string;
}

/**
 * Resolves skin-native HUD semantic tokens strictly from `ThemeTokens`
 * so all 10 openRunner skins (01–10) match `ui_styles_showcase.html`
 * across daylight HUDs, pure dark HUDs, and hybrid dark-HUD light skins
 * (Chrono LCD, Heritage Racing Green).
 */
export function getHudSemanticPalette(theme: ThemeTokens): HudSemanticPalette {
  const { colors, surface, skinId, mode } = theme;
  const isDarkHud = surface.hudIsDark;
  const isHybridDarkHud = isDarkHud && mode === 'light';
  const isZine = skinId === 'zine';
  const isChrono = skinId === 'chrono';
  const isHeritage = skinId === 'heritage';

  const pillBg = isHybridDarkHud ? colors.hudSurface : colors.surfaceMuted;

  const softAccentBg = isHeritage
    ? 'rgba(227, 189, 107, 0.18)'
    : isChrono
      ? 'rgba(255, 79, 0, 0.18)'
      : colors.accentSoft;

  const softAccentFg = isZine ? colors.hudTextPrimary : colors.hudAccent;

  const good = isHybridDarkHud ? DARK_PACE_ZONES.E.solid : colors.emerald;
  const goodBg = isHybridDarkHud ? DARK_PACE_ZONES.E.bg : colors.emeraldSoft;
  const onGoodFg = skinId === 'alpine' || skinId === 'titanium' ? colors.textInverse : '#FFFFFF';

  const warn = isHybridDarkHud ? DARK_PACE_ZONES.T.solid : colors.amber;
  const warnBg = isHybridDarkHud ? DARK_PACE_ZONES.T.bg : colors.amberSoft;
  const warnPillFg = isZine ? colors.hudTextPrimary : warn;
  const onWarnFg =
    isDarkHud || skinId === 'aero' || isHybridDarkHud ? '#09090B' : '#FFFFFF';

  const danger = isHybridDarkHud ? DARK_PACE_ZONES.R.solid : colors.danger;
  const dangerBg = isHybridDarkHud ? DARK_PACE_ZONES.R.bg : colors.dangerSoft;
  const onDangerFg = '#FFFFFF';

  const info = isHybridDarkHud ? DARK_PACE_ZONES.M.solid : colors.sky;
  const infoBg = isHybridDarkHud ? DARK_PACE_ZONES.M.bg : colors.skySoft;

  return {
    isDarkHud,
    isHybridDarkHud,
    isZine,
    isChrono,
    isHeritage,
    dividerWidth: isZine ? 1.5 : 1,
    pillBg,
    trackBg: pillBg,
    softAccentBg,
    softAccentFg,
    hudButtonRadius: isZine || isChrono ? 6 : 10,
    simPillRadius: isZine || isChrono ? 6 : 8,
    whisperRadius: isZine || isChrono ? 8 : 12,
    statusTagRadius: 6,
    heroActiveColor: colors.hudTextPrimary,
    good,
    goodSolid: good,
    goodBg,
    goodPillFg: good,
    onGoodFg,
    warn,
    warnBg,
    warnPillFg,
    onWarnFg,
    danger,
    dangerBg,
    dangerPillFg: danger,
    onDangerFg,
    info,
    infoBg,
    infoPillFg: info,
    neutralBg: pillBg,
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
