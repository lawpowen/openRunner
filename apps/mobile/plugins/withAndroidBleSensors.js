/**
 * Expo Config Plugin: Android BLE Heart Rate & Running Speed/Cadence Sensors
 *
 * Idempotently configures `AndroidManifest.xml` during `expo prebuild --platform android`:
 *   1. Android <= 11 (API <= 30):
 *      - `android.permission.BLUETOOTH` (`android:maxSdkVersion="30"`)
 *      - `android.permission.BLUETOOTH_ADMIN` (`android:maxSdkVersion="30"`)
 *   2. Android 12+ (API 31+):
 *      - `android.permission.BLUETOOTH_SCAN` (`android:usesPermissionFlags="neverForLocation"`, `tools:targetApi="s"`)
 *      - `android.permission.BLUETOOTH_CONNECT`
 *   3. Hardware feature (optional so devices without BLE can still install):
 *      - `<uses-feature android:name="android.hardware.bluetooth_le" android:required="false" />`
 */

const { withAndroidManifest } = require('expo/config-plugins');

const BLE_PERMISSIONS = [
  {
    'android:name': 'android.permission.BLUETOOTH',
    'android:maxSdkVersion': '30',
  },
  {
    'android:name': 'android.permission.BLUETOOTH_ADMIN',
    'android:maxSdkVersion': '30',
  },
  {
    'android:name': 'android.permission.BLUETOOTH_SCAN',
    'android:usesPermissionFlags': 'neverForLocation',
    'tools:targetApi': 's',
  },
  {
    'android:name': 'android.permission.BLUETOOTH_CONNECT',
  },
];

const BLE_HARDWARE_FEATURE = {
  'android:name': 'android.hardware.bluetooth_le',
  'android:required': 'false',
};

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

function upsertPermissions(manifest, entries) {
  const list = ensureArray(manifest, 'uses-permission');
  for (const attrs of entries) {
    const name = attrs['android:name'];
    const existing = list.find((item) => item?.$?.['android:name'] === name);
    if (existing) {
      existing.$ = {
        ...existing.$,
        ...attrs,
      };
    } else {
      list.push({
        $: { ...attrs },
      });
    }
  }
}

function upsertUsesFeature(manifest, featureAttrs) {
  const list = ensureArray(manifest, 'uses-feature');
  const name = featureAttrs['android:name'];
  const existing = list.find((item) => item?.$?.['android:name'] === name);
  if (existing) {
    existing.$ = {
      ...existing.$,
      ...featureAttrs,
    };
  } else {
    list.push({
      $: { ...featureAttrs },
    });
  }
}

/**
 * @param {import('expo/config').ExpoConfig} config
 */
function withAndroidBleSensors(config) {
  return withAndroidManifest(config, (mod) => {
    const manifest = mod.modResults.manifest;
    ensureToolsNamespace(manifest);
    upsertPermissions(manifest, BLE_PERMISSIONS);
    upsertUsesFeature(manifest, BLE_HARDWARE_FEATURE);
    return mod;
  });
}

module.exports = withAndroidBleSensors;
