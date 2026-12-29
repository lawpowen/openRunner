/**
 * Expo Config Plugin: Android Dynamic Launcher Icons (R6 default + R5, T4, T4D)
 *
 * Keeps Continuous Native Generation (CNG) 100% intact (no committed android/ folder).
 * During `npx expo prebuild --platform android`, this plugin idempotently:
 *   1. Copies the adaptive icon PNG layers (`ic_launcher_{fg,bg,mono}_{r6,r5,t4,t4d}.png`)
 *      from `native/android-icons/` into `android/app/src/main/res/drawable-nodpi/`.
 *   2. Copies the legacy full-bleed PNGs (`ic_launcher_legacy_{r6,r5,t4,t4d}.png`) into
 *      `android/app/src/main/res/mipmap-xxxhdpi/ic_launcher_{r6,r5,t4,t4d}.png` (API < 26 fallback).
 *   3. Generates 4 adaptive icon XML descriptors in `android/app/src/main/res/mipmap-anydpi-v26/`:
 *      `ic_launcher_r6.xml`, `ic_launcher_r5.xml`, `ic_launcher_t4.xml`, `ic_launcher_t4d.xml`.
 *   4. Appends targeted R8/ProGuard keep rules for `dev.openrunner.app.icons.**` in
 *      `android/app/proguard-rules.pro`.
 *   5. Updates `AndroidManifest.xml`:
 *      - Moves ONLY the `MAIN` + `LAUNCHER` intent-filter off `.MainActivity` (preserving
 *        `VIEW` deep links and `ACTION_SEND` share filters on `.MainActivity`).
 *      - Registers 4 `<activity-alias>` launcher entries targeting `.MainActivity`:
 *        `.MainActivityAliasR6` (`enabled="true"`), `.MainActivityAliasR5` (`false`),
 *        `.MainActivityAliasT4` (`false`), `.MainActivityAliasT4D` (`false`).
 */

const fs = require('node:fs');
const path = require('node:path');
const {
  AndroidConfig,
  withAndroidManifest,
  withDangerousMod,
} = require('expo/config-plugins');

const ICON_VARIANTS = [
  { id: 'r6', aliasName: '.MainActivityAliasR6', enabledByDefault: true },
  { id: 'r5', aliasName: '.MainActivityAliasR5', enabledByDefault: false },
  { id: 't4', aliasName: '.MainActivityAliasT4', enabledByDefault: false },
  { id: 't4d', aliasName: '.MainActivityAliasT4D', enabledByDefault: false },
];

const PROGUARD_MARKER_START = '# @openrunner-dynamic-icons-proguard-start';
const PROGUARD_MARKER_END = '# @openrunner-dynamic-icons-proguard-end';

const PROGUARD_KEEP_BLOCK = `
${PROGUARD_MARKER_START}
# Keep OpenRunner dynamic launcher icon Expo module under R8
-keep class dev.openrunner.app.icons.** { *; }
${PROGUARD_MARKER_END}
`;

function stripMarkedBlock(contents, startMarker, endMarker) {
  const startIdx = contents.indexOf(startMarker);
  const endIdx = contents.indexOf(endMarker);
  if (startIdx === -1 || endIdx === -1 || endIdx < startIdx) {
    return contents;
  }
  const before = contents.slice(0, startIdx).trimEnd();
  const after = contents.slice(endIdx + endMarker.length).trimStart();
  return after ? `${before}\n${after}` : `${before}\n`;
}

function ensureArray(parent, key) {
  if (!Array.isArray(parent[key])) {
    parent[key] = parent[key] ? [parent[key]] : [];
  }
  return parent[key];
}

function upsertByName(list, attrName, entry) {
  const existingIdx = list.findIndex((item) => item?.$?.['android:name'] === attrName);
  if (existingIdx >= 0) {
    list[existingIdx] = entry;
  } else {
    list.push(entry);
  }
}

function isMainLauncherFilter(filter) {
  const actions = Array.isArray(filter?.action) ? filter.action : [];
  const categories = Array.isArray(filter?.category) ? filter.category : [];
  const hasMain = actions.some((a) => a?.$?.['android:name'] === 'android.intent.action.MAIN');
  const hasLauncher = categories.some(
    (c) => c?.$?.['android:name'] === 'android.intent.category.LAUNCHER',
  );
  return hasMain && hasLauncher;
}

function installDynamicIconResources(projectRoot, androidRoot) {
  const sourceDir = path.join(projectRoot, 'native', 'android-icons');
  const resDir = path.join(androidRoot, 'app', 'src', 'main', 'res');
  const drawableNodpiDir = path.join(resDir, 'drawable-nodpi');
  const mipmapAnydpiDir = path.join(resDir, 'mipmap-anydpi-v26');
  const mipmapXxxhdpiDir = path.join(resDir, 'mipmap-xxxhdpi');

  fs.mkdirSync(drawableNodpiDir, { recursive: true });
  fs.mkdirSync(mipmapAnydpiDir, { recursive: true });
  fs.mkdirSync(mipmapXxxhdpiDir, { recursive: true });

  for (const variant of ICON_VARIANTS) {
    const id = variant.id;
    const layers = [
      `ic_launcher_bg_${id}.png`,
      `ic_launcher_fg_${id}.png`,
      `ic_launcher_mono_${id}.png`,
    ];

    for (const filename of layers) {
      const src = path.join(sourceDir, filename);
      if (!fs.existsSync(src)) {
        throw new Error(`withAndroidDynamicIcons: missing PNG resource ${src}`);
      }
      fs.copyFileSync(src, path.join(drawableNodpiDir, filename));
    }

    const legacySrc = path.join(sourceDir, `ic_launcher_legacy_${id}.png`);
    if (!fs.existsSync(legacySrc)) {
      throw new Error(`withAndroidDynamicIcons: missing legacy PNG resource ${legacySrc}`);
    }
    fs.copyFileSync(legacySrc, path.join(mipmapXxxhdpiDir, `ic_launcher_${id}.png`));

    const adaptiveXml = [
      '<?xml version="1.0" encoding="utf-8"?>',
      '<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">',
      `    <background android:drawable="@drawable/ic_launcher_bg_${id}"/>`,
      `    <foreground android:drawable="@drawable/ic_launcher_fg_${id}"/>`,
      `    <monochrome android:drawable="@drawable/ic_launcher_mono_${id}"/>`,
      '</adaptive-icon>',
      '',
    ].join('\n');

    fs.writeFileSync(path.join(mipmapAnydpiDir, `ic_launcher_${id}.xml`), adaptiveXml, 'utf8');
  }

  // Idempotently keep our Expo module package in R8
  const proguardPath = path.join(androidRoot, 'app', 'proguard-rules.pro');
  if (fs.existsSync(proguardPath)) {
    const existing = fs.readFileSync(proguardPath, 'utf8');
    const cleaned = stripMarkedBlock(existing, PROGUARD_MARKER_START, PROGUARD_MARKER_END);
    fs.writeFileSync(proguardPath, `${cleaned.trimEnd()}\n${PROGUARD_KEEP_BLOCK}`, 'utf8');
  }
}

/**
 * @param {import('expo/config').ExpoConfig} config
 */
function withAndroidDynamicIcons(config) {
  let nextConfig = config;

  // 1. Copy PNG layers + write adaptive-icon XML descriptors + ProGuard keep rules
  nextConfig = withDangerousMod(nextConfig, [
    'android',
    async (mod) => {
      installDynamicIconResources(mod.modRequest.projectRoot, mod.modRequest.platformProjectRoot);
      return mod;
    },
  ]);

  // 2. Move MAIN+LAUNCHER onto 4 <activity-alias> entries (R6 enabled by default)
  nextConfig = withAndroidManifest(nextConfig, (mod) => {
    const mainApplication = AndroidConfig.Manifest.getMainApplicationOrThrow(mod.modResults);
    const mainActivity = AndroidConfig.Manifest.getMainActivityOrThrow(mod.modResults);

    const existingFilters = ensureArray(mainActivity, 'intent-filter');
    mainActivity['intent-filter'] = existingFilters.filter((f) => !isMainLauncherFilter(f));

    // Keep .MainActivity exported so deep links, ACTION_SEND, and aliases target it cleanly
    if (!mainActivity.$) {
      mainActivity.$ = {};
    }
    mainActivity.$['android:exported'] = 'true';

    const aliases = ensureArray(mainApplication, 'activity-alias');
    for (const variant of ICON_VARIANTS) {
      upsertByName(aliases, variant.aliasName, {
        $: {
          'android:name': variant.aliasName,
          'android:enabled': variant.enabledByDefault ? 'true' : 'false',
          'android:exported': 'true',
          'android:icon': `@mipmap/ic_launcher_${variant.id}`,
          'android:roundIcon': `@mipmap/ic_launcher_${variant.id}`,
          'android:label': '@string/app_name',
          'android:targetActivity': '.MainActivity',
        },
        'intent-filter': [
          {
            action: [
              {
                $: {
                  'android:name': 'android.intent.action.MAIN',
                },
              },
            ],
            category: [
              {
                $: {
                  'android:name': 'android.intent.category.LAUNCHER',
                },
              },
            ],
          },
        ],
      });
    }

    return mod;
  });

  return nextConfig;
}

module.exports = withAndroidDynamicIcons;
