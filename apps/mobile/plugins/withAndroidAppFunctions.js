/**
 * Expo Config Plugin: Android 16+ Gemini AppFunctions & Local Network Security Config
 *
 * Keeps Continuous Native Generation (CNG) 100% intact (no committed android/ folder).
 * During `npx expo prebuild --platform android`, this plugin idempotently:
 *   1. Adds KSP (`com.google.devtools.ksp:symbol-processing-gradle-plugin:2.3.4`) to root
 *      `android/build.gradle` `buildscript.dependencies` (Groovy & Kotlin DSL safe).
 *   2. Applies `com.google.devtools.ksp` and adds `androidx.appfunctions:appfunctions:1.0.0`,
 *      `ksp("androidx.appfunctions:appfunctions-compiler:1.0.0")`, and
 *      `kotlinx-coroutines-android:1.10.2` to `android/app/build.gradle`.
 *   3. Copies `OpenRunnerSqliteBridge.kt` & `OpenRunnerAppFunctions.kt` into
 *      `android/app/src/main/java/dev/openrunner/app/appfunctions/`.
 *   4. Copies `app_metadata.xml` & `network_security_config.xml` into
 *      `android/app/src/main/res/xml/`.
 *   5. Appends targeted R8/ProGuard keep rules for `dev.openrunner.app.appfunctions.**`
 *      into `android/app/proguard-rules.pro`.
 *   6. Updates `AndroidManifest.xml`:
 *      - Sets `android:networkSecurityConfig="@xml/network_security_config"` on `<application>`
 *      - Registers `<service android:name=".appfunctions.OpenRunnerAppFunctionService" ...>`
 *      - Registers `<property android:name="android.app.appfunctions.app_metadata" ...>`
 *      - Registers `ACTION_SEND` (`text/plain`, `application/json`) intent-filter on `.MainActivity`
 */

const fs = require('node:fs');
const path = require('node:path');
const {
  AndroidConfig,
  withAndroidManifest,
  withAppBuildGradle,
  withDangerousMod,
  withProjectBuildGradle,
} = require('expo/config-plugins');

const KSP_VERSION = '2.3.4';
const APPFUNCTIONS_VERSION = '1.0.0';
const COROUTINES_VERSION = '1.10.2';

const ROOT_MARKER_START = '// @openrunner-appfunctions-ksp-start';
const ROOT_MARKER_END = '// @openrunner-appfunctions-ksp-end';

const APP_MARKER_START = '// @openrunner-appfunctions-start';
const APP_MARKER_END = '// @openrunner-appfunctions-end';

const PROGUARD_MARKER_START = '# @openrunner-appfunctions-proguard-start';
const PROGUARD_MARKER_END = '# @openrunner-appfunctions-proguard-end';

const GROOVY_APP_BLOCK = `
${APP_MARKER_START}
apply plugin: "com.google.devtools.ksp"

dependencies {
    implementation("androidx.appfunctions:appfunctions:${APPFUNCTIONS_VERSION}")
    ksp("androidx.appfunctions:appfunctions-compiler:${APPFUNCTIONS_VERSION}")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:${COROUTINES_VERSION}")
}
${APP_MARKER_END}
`;

const KOTLIN_APP_BLOCK = `
${APP_MARKER_START}
apply(plugin = "com.google.devtools.ksp")

dependencies {
    add("implementation", "androidx.appfunctions:appfunctions:${APPFUNCTIONS_VERSION}")
    add("ksp", "androidx.appfunctions:appfunctions-compiler:${APPFUNCTIONS_VERSION}")
    add("implementation", "org.jetbrains.kotlinx:kotlinx-coroutines-android:${COROUTINES_VERSION}")
}
${APP_MARKER_END}
`;

const PROGUARD_KEEP_BLOCK = `
${PROGUARD_MARKER_START}
# Keep Android 16+ Jetpack AppFunctions service, KSP registries & @AppFunctionSerializable DTOs under R8
-keep class dev.openrunner.app.appfunctions.** { *; }
-keep class appfunctions_aggregated_deps.** { *; }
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

function injectRootKspClasspath(contents) {
  const cleaned = stripMarkedBlock(contents, ROOT_MARKER_START, ROOT_MARKER_END);
  if (cleaned.includes('com.google.devtools.ksp:symbol-processing-gradle-plugin')) {
    return cleaned;
  }

  const snippet = [
    `    ${ROOT_MARKER_START}`,
    `    classpath("com.google.devtools.ksp:symbol-processing-gradle-plugin:${KSP_VERSION}")`,
    `    ${ROOT_MARKER_END}`,
  ].join('\n');

  // Insert inside buildscript { ... dependencies { ... } }
  const buildscriptDepsRegex = /(buildscript\s*\{[\s\S]*?dependencies\s*\{)/m;
  if (buildscriptDepsRegex.test(cleaned)) {
    return cleaned.replace(buildscriptDepsRegex, `$1\n${snippet}`);
  }

  // Fallback: prepend buildscript block if absent
  return `buildscript {\n  repositories {\n    google()\n    mavenCentral()\n  }\n  dependencies {\n${snippet}\n  }\n}\n\n${cleaned}`;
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

function hasActionSendFilter(intentFilters) {
  return intentFilters.some((filter) => {
    const actions = Array.isArray(filter?.action) ? filter.action : [];
    const data = Array.isArray(filter?.data) ? filter.data : [];
    const hasSend = actions.some((a) => a?.$?.['android:name'] === 'android.intent.action.SEND');
    const hasJsonOrText = data.some(
      (d) =>
        d?.$?.['android:mimeType'] === 'application/json' ||
        d?.$?.['android:mimeType'] === 'text/plain',
    );
    return hasSend && hasJsonOrText;
  });
}

function copyNativeAppFunctionsFiles(projectRoot, androidRoot) {
  const sourceDir = path.join(projectRoot, 'native', 'android-appfunctions');
  const javaDestDir = path.join(
    androidRoot,
    'app',
    'src',
    'main',
    'java',
    'dev',
    'openrunner',
    'app',
    'appfunctions',
  );
  const xmlDestDir = path.join(androidRoot, 'app', 'src', 'main', 'res', 'xml');

  fs.mkdirSync(javaDestDir, { recursive: true });
  fs.mkdirSync(xmlDestDir, { recursive: true });

  const kotlinFiles = ['OpenRunnerSqliteBridge.kt', 'OpenRunnerAppFunctions.kt'];
  for (const filename of kotlinFiles) {
    const src = path.join(sourceDir, filename);
    if (!fs.existsSync(src)) {
      throw new Error(`withAndroidAppFunctions: missing Kotlin source file ${src}`);
    }
    fs.copyFileSync(src, path.join(javaDestDir, filename));
  }

  const xmlFiles = ['app_metadata.xml', 'network_security_config.xml'];
  for (const filename of xmlFiles) {
    const src = path.join(sourceDir, filename);
    if (!fs.existsSync(src)) {
      throw new Error(`withAndroidAppFunctions: missing XML resource file ${src}`);
    }
    fs.copyFileSync(src, path.join(xmlDestDir, filename));
  }

  // Idempotently add targeted R8/ProGuard keep rules for our AppFunctions package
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
function withAndroidAppFunctions(config) {
  let nextConfig = config;

  // 1. Root android/build.gradle — KSP Gradle plugin classpath
  nextConfig = withProjectBuildGradle(nextConfig, (mod) => {
    mod.modResults.contents = injectRootKspClasspath(mod.modResults.contents);
    return mod;
  });

  // 2. Module android/app/build.gradle — KSP plugin + AppFunctions 1.0.0 & Coroutines deps
  nextConfig = withAppBuildGradle(nextConfig, (mod) => {
    const clean = stripMarkedBlock(mod.modResults.contents, APP_MARKER_START, APP_MARKER_END);
    const block = mod.modResults.language === 'kt' ? KOTLIN_APP_BLOCK : GROOVY_APP_BLOCK;
    mod.modResults.contents = `${clean.trimEnd()}\n${block}`;
    return mod;
  });

  // 3. Copy Kotlin sources + XML resources + ProGuard keep rules
  nextConfig = withDangerousMod(nextConfig, [
    'android',
    async (mod) => {
      copyNativeAppFunctionsFiles(mod.modRequest.projectRoot, mod.modRequest.platformProjectRoot);
      return mod;
    },
  ]);

  // 4. Update AndroidManifest.xml (networkSecurityConfig, AppFunctionService, app_metadata, ACTION_SEND)
  nextConfig = withAndroidManifest(nextConfig, (mod) => {
    const manifest = mod.modResults.manifest;
    if (!manifest.$) {
      manifest.$ = {};
    }
    if (!manifest.$['xmlns:tools']) {
      manifest.$['xmlns:tools'] = 'http://schemas.android.com/tools';
    }

    const mainApplication = AndroidConfig.Manifest.getMainApplicationOrThrow(mod.modResults);
    if (!mainApplication.$) {
      mainApplication.$ = {};
    }
    mainApplication.$['android:networkSecurityConfig'] = '@xml/network_security_config';

    // <property android:name="android.app.appfunctions.app_metadata" android:resource="@xml/app_metadata" />
    const appProperties = ensureArray(mainApplication, 'property');
    upsertByName(appProperties, 'android.app.appfunctions.app_metadata', {
      $: {
        'android:name': 'android.app.appfunctions.app_metadata',
        'android:resource': '@xml/app_metadata',
      },
    });

    // <service android:name=".appfunctions.OpenRunnerAppFunctionService" ...>
    const services = ensureArray(mainApplication, 'service');
    upsertByName(services, '.appfunctions.OpenRunnerAppFunctionService', {
      $: {
        'android:name': '.appfunctions.OpenRunnerAppFunctionService',
        'android:permission': 'android.permission.BIND_APP_FUNCTION_SERVICE',
        'android:exported': 'true',
        'tools:targetApi': '36',
      },
      property: [
        {
          $: {
            'android:name': 'android.app.appfunctions.schema',
            'android:value': 'app_functions_schema.xsd',
          },
        },
        {
          $: {
            'android:name': 'android.app.appfunctions.v2',
            'android:value': 'openrunner_app_function_service.xml',
          },
        },
      ],
      'intent-filter': [
        {
          action: [
            {
              $: {
                'android:name': 'android.app.appfunctions.AppFunctionService',
              },
            },
          ],
        },
      ],
    });

    // Add ACTION_SEND (text/plain, application/json) on .MainActivity for cross-version JSON/GPX share sheet
    const mainActivity = AndroidConfig.Manifest.getMainActivityOrThrow(mod.modResults);
    const intentFilters = ensureArray(mainActivity, 'intent-filter');
    if (!hasActionSendFilter(intentFilters)) {
      intentFilters.push({
        action: [
          {
            $: {
              'android:name': 'android.intent.action.SEND',
            },
          },
        ],
        category: [
          {
            $: {
              'android:name': 'android.intent.category.DEFAULT',
            },
          },
        ],
        data: [
          {
            $: {
              'android:mimeType': 'text/plain',
            },
          },
          {
            $: {
              'android:mimeType': 'application/json',
            },
          },
        ],
      });
    }

    return mod;
  });

  return nextConfig;
}

module.exports = withAndroidAppFunctions;
