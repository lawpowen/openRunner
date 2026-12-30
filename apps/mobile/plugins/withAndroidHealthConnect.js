/**
 * Expo Config Plugin: Android Health Connect Integration
 *
 * Idempotently configures `AndroidManifest.xml` during `expo prebuild --platform android`:
 *   1. Adds `<uses-sdk tools:overrideLibrary="androidx.health.connect.client" />` so
 *      `androidx.health.connect:connect-client:1.1.0` merges cleanly with `minSdk 24`.
 *   2. Adds Health Connect READ permissions:
 *      - `android.permission.health.READ_HEART_RATE`
 *      - `android.permission.health.READ_EXERCISE`
 *      - `android.permission.health.READ_DISTANCE`
 *      - `android.permission.health.READ_STEPS`
 *      - `android.permission.health.READ_SPEED`
 *      - `android.permission.health.READ_EXERCISE_ROUTE`
 *      - `android.permission.health.READ_EXERCISE_ROUTES`
 *      - `android.permission.health.READ_RESTING_HEART_RATE`
 *   3. Adds `<queries>` entry for `com.google.android.apps.healthdata` (and rationale intent).
 *   4. Adds `androidx.health.ACTION_SHOW_PERMISSIONS_RATIONALE` intent-filter to `.MainActivity`
 *      (Android 13 and lower).
 *   5. Adds Android 14+ `VIEW_PERMISSION_USAGE` `<activity-alias>` targeting `.MainActivity`
 *      with `android.permission.START_VIEW_PERMISSION_USAGE` and category
 *      `android.intent.category.HEALTH_PERMISSIONS`.
 */

const { AndroidConfig, withAndroidManifest } = require('expo/config-plugins');

const HEALTH_CONNECT_PACKAGE = 'com.google.android.apps.healthdata';
const HEALTH_CONNECT_OVERRIDE_LIB = 'androidx.health.connect.client';
const ACTION_SHOW_PERMISSIONS_RATIONALE = 'androidx.health.ACTION_SHOW_PERMISSIONS_RATIONALE';
const VIEW_PERMISSION_USAGE_ALIAS = 'ViewPermissionUsageActivity';

const HEALTH_CONNECT_PERMISSIONS = [
  'android.permission.health.READ_HEART_RATE',
  'android.permission.health.READ_EXERCISE',
  'android.permission.health.READ_DISTANCE',
  'android.permission.health.READ_STEPS',
  'android.permission.health.READ_SPEED',
  'android.permission.health.READ_EXERCISE_ROUTE',
  'android.permission.health.READ_EXERCISE_ROUTES',
  'android.permission.health.READ_RESTING_HEART_RATE',
];

function ensureArray(parent, key) {
  if (!Array.isArray(parent[key])) {
    parent[key] = parent[key] ? [parent[key]] : [];
  }
  return parent[key];
}

function ensureToolsNamespace(manifest) {
  if (!manifest.$) {
    manifest.$ = {};
  }
  if (!manifest.$['xmlns:tools']) {
    manifest.$['xmlns:tools'] = 'http://schemas.android.com/tools';
  }
}

function ensureOverrideLibrary(manifest, libraryPackage) {
  const usesSdkList = ensureArray(manifest, 'uses-sdk');
  if (usesSdkList.length === 0) {
    usesSdkList.push({
      $: {
        'tools:overrideLibrary': libraryPackage,
      },
    });
    return;
  }

  const first = usesSdkList[0];
  if (!first.$) {
    first.$ = {};
  }
  const existingRaw = first.$['tools:overrideLibrary'] || '';
  const libs = existingRaw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (!libs.includes(libraryPackage)) {
    libs.push(libraryPackage);
    first.$['tools:overrideLibrary'] = libs.join(',');
  }
}

function ensurePermissions(manifest, permissions) {
  const list = ensureArray(manifest, 'uses-permission');
  for (const name of permissions) {
    const exists = list.some((item) => item?.$?.['android:name'] === name);
    if (!exists) {
      list.push({
        $: {
          'android:name': name,
        },
      });
    }
  }
}

function ensureHealthConnectQueries(manifest) {
  const queriesList = ensureArray(manifest, 'queries');
  if (queriesList.length === 0) {
    queriesList.push({});
  }
  const queries = queriesList[0];

  const packages = ensureArray(queries, 'package');
  const hasHealthDataPkg = packages.some(
    (pkg) => pkg?.$?.['android:name'] === HEALTH_CONNECT_PACKAGE,
  );
  if (!hasHealthDataPkg) {
    packages.push({
      $: {
        'android:name': HEALTH_CONNECT_PACKAGE,
      },
    });
  }

  const intents = ensureArray(queries, 'intent');
  const hasRationaleQuery = intents.some((intent) => {
    const actions = Array.isArray(intent?.action) ? intent.action : [];
    return actions.some((a) => a?.$?.['android:name'] === ACTION_SHOW_PERMISSIONS_RATIONALE);
  });
  if (!hasRationaleQuery) {
    intents.push({
      action: [
        {
          $: {
            'android:name': ACTION_SHOW_PERMISSIONS_RATIONALE,
          },
        },
      ],
    });
  }
}

function ensureRationaleIntentFilter(mainActivity) {
  const filters = ensureArray(mainActivity, 'intent-filter');
  const hasRationale = filters.some((filter) => {
    const actions = Array.isArray(filter?.action) ? filter.action : [];
    return actions.some((a) => a?.$?.['android:name'] === ACTION_SHOW_PERMISSIONS_RATIONALE);
  });
  if (!hasRationale) {
    filters.push({
      action: [
        {
          $: {
            'android:name': ACTION_SHOW_PERMISSIONS_RATIONALE,
          },
        },
      ],
    });
  }
}

function ensureViewPermissionUsageAlias(mainApplication) {
  const aliases = ensureArray(mainApplication, 'activity-alias');
  const aliasEntry = {
    $: {
      'android:name': VIEW_PERMISSION_USAGE_ALIAS,
      'android:exported': 'true',
      'android:targetActivity': '.MainActivity',
      'android:permission': 'android.permission.START_VIEW_PERMISSION_USAGE',
    },
    'intent-filter': [
      {
        action: [
          {
            $: {
              'android:name': 'android.intent.action.VIEW_PERMISSION_USAGE',
            },
          },
        ],
        category: [
          {
            $: {
              'android:name': 'android.intent.category.HEALTH_PERMISSIONS',
            },
          },
        ],
      },
    ],
  };

  const existingIdx = aliases.findIndex(
    (item) => item?.$?.['android:name'] === VIEW_PERMISSION_USAGE_ALIAS,
  );
  if (existingIdx >= 0) {
    aliases[existingIdx] = aliasEntry;
  } else {
    aliases.push(aliasEntry);
  }
}

/**
 * @param {import('expo/config').ExpoConfig} config
 */
function withAndroidHealthConnect(config) {
  return withAndroidManifest(config, (mod) => {
    const manifest = mod.modResults.manifest;
    const mainApplication = AndroidConfig.Manifest.getMainApplicationOrThrow(mod.modResults);
    const mainActivity = AndroidConfig.Manifest.getMainActivityOrThrow(mod.modResults);

    ensureToolsNamespace(manifest);
    ensureOverrideLibrary(manifest, HEALTH_CONNECT_OVERRIDE_LIB);
    ensurePermissions(manifest, HEALTH_CONNECT_PERMISSIONS);
    ensureHealthConnectQueries(manifest);
    ensureRationaleIntentFilter(mainActivity);
    ensureViewPermissionUsageAlias(mainApplication);

    return mod;
  });
}

module.exports = withAndroidHealthConnect;
