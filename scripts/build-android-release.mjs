#!/usr/bin/env node
/**
 * Cross-platform Android Release APK builder (Expo CNG Prebuild + Gradle assembleRelease).
 *
 * Works locally on Windows / macOS / Linux and mirrors the GitHub Actions release pipeline.
 *
 * Usage:
 *   npm run android:release
 *   node scripts/build-android-release.mjs --clean
 *   node scripts/build-android-release.mjs --version 1.0.0 --version-code 10000
 *   node scripts/build-android-release.mjs --unsigned   # Allow unsigned test release build
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const mobileDir = path.join(repoRoot, 'apps', 'mobile');
const androidDir = path.join(mobileDir, 'android');
const signingPropsPath = path.join(mobileDir, 'signing', 'keystore.properties');
const artifactsDir = path.join(repoRoot, 'release-artifacts');

function parseArgs(argv) {
  const opts = {
    clean: false,
    unsigned: false,
    debugSigned: false,
    skipPreflight: false,
    version: null,
    versionCode: null,
    abi: null,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--clean') opts.clean = true;
    else if (arg === '--unsigned') opts.unsigned = true;
    else if (arg === '--debug-signed') opts.debugSigned = true;
    else if (arg === '--skip-preflight') opts.skipPreflight = true;
    else if (arg === '--version' && argv[i + 1]) {
      opts.version = argv[++i];
    } else if (arg === '--version-code' && argv[i + 1]) {
      opts.versionCode = argv[++i];
    } else if (arg === '--abi' && argv[i + 1]) {
      opts.abi = argv[++i];
    }
  }
  return opts;
}

function runOrFail(cmd, args, options) {
  const label = `${cmd} ${args.join(' ')}`;
  console.log(`\n> ${label}`);
  const needsWinShell = process.platform === 'win32' && /\.(cmd|bat)$/i.test(cmd);
  const result = spawnSync(cmd, args, {
    stdio: 'inherit',
    shell: needsWinShell,
    ...options,
  });
  if (result.error) {
    console.error(`Failed to run "${label}": ${result.error.message}`);
    process.exit(1);
  }
  if (result.status !== 0) {
    console.error(`Command exited with code ${result.status}: ${label}`);
    process.exit(result.status ?? 1);
  }
}

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

function findPreferredCmakeVersion(androidHome) {
  if (!androidHome) return null;
  const cmakeDir = path.join(androidHome, 'cmake');
  if (!fs.existsSync(cmakeDir)) return null;
  const versions = fs
    .readdirSync(cmakeDir)
    .filter((entry) => /^\d+\.\d+\.\d+/.test(entry))
    .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
  // Prefer CMake >= 3.30 (ships Ninja 1.12+ with Windows long-path support)
  return versions.find((v) => {
    const [maj, min] = v.split('.').map(Number);
    return maj > 3 || (maj === 3 && min >= 30);
  }) ?? null;
}

function findBuildTool(androidHome, baseName) {
  if (!androidHome) return null;
  const buildToolsDir = path.join(androidHome, 'build-tools');
  if (!fs.existsSync(buildToolsDir)) return null;
  const versions = fs
    .readdirSync(buildToolsDir)
    .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
  const binName = process.platform === 'win32' ? `${baseName}.bat` : baseName;
  const exeName = process.platform === 'win32' ? `${baseName}.exe` : baseName;
  for (const ver of versions) {
    const candidateBat = path.join(buildToolsDir, ver, binName);
    if (fs.existsSync(candidateBat)) return candidateBat;
    const candidateExe = path.join(buildToolsDir, ver, exeName);
    if (fs.existsSync(candidateExe)) return candidateExe;
  }
  return null;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!opts.skipPreflight) {
    runOrFail(process.execPath, [path.join(__dirname, 'lint-guardrails.mjs')], { cwd: repoRoot });
  }
  const appJson = JSON.parse(fs.readFileSync(path.join(mobileDir, 'app.json'), 'utf8'));
  const versionName = (opts.version || process.env.OPENRUNNER_VERSION_NAME || appJson.expo.version).replace(/^v/, '');

  const hasEnvSigning = Boolean(
    process.env.OPENRUNNER_UPLOAD_STORE_FILE &&
      process.env.OPENRUNNER_UPLOAD_STORE_PASSWORD &&
      process.env.OPENRUNNER_UPLOAD_KEY_ALIAS,
  );
  const hasPropsSigning = fs.existsSync(signingPropsPath);
  const hasReleaseSigning = hasEnvSigning || hasPropsSigning;

  if (!hasReleaseSigning && !opts.unsigned && !opts.debugSigned) {
    console.error(
      'No Android release signing credentials found.\n' +
        `Expected either environment variables (OPENRUNNER_UPLOAD_*) or ${signingPropsPath}.\n` +
        'Run `npm run android:keystore:init` to generate a release keystore, or pass `--unsigned` for an unsigned test APK.',
    );
    process.exit(1);
  }

  const androidHome = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT;
  if (!androidHome) {
    console.error('ANDROID_HOME (or ANDROID_SDK_ROOT) is not set. Configure your Android SDK path first.');
    process.exit(1);
  }

  const env = {
    ...process.env,
    ANDROID_HOME: androidHome,
    ANDROID_SDK_ROOT: androidHome,
    OPENRUNNER_VERSION_NAME: versionName,
  };
  if (process.platform === 'win32') {
    if (!env.OPENRUNNER_CMAKE_VERSION) {
      const modernCmake = findPreferredCmakeVersion(androidHome);
      if (modernCmake) {
        env.OPENRUNNER_CMAKE_VERSION = modernCmake;
        console.log(`Using Android SDK CMake ${modernCmake} (Ninja 1.12+ Windows long-path support).`);
      }
    }
    if (!env.OPENRUNNER_CMAKE_OBJECT_PATH_MAX) {
      // Forces CMake Ninja to MD5-hash long object directories so Windows stays under MAX_PATH (260)
      env.OPENRUNNER_CMAKE_OBJECT_PATH_MAX = '200';
    }
    if (!env.OPENRUNNER_CMAKE_STAGING_DIR) {
      env.OPENRUNNER_CMAKE_STAGING_DIR = path.join(repoRoot, '.cxx');
    }
  }
  if (opts.versionCode) {
    env.OPENRUNNER_VERSION_CODE = String(opts.versionCode);
  }
  if (opts.debugSigned) {
    env.OPENRUNNER_ALLOW_DEBUG_RELEASE_SIGNING = '1';
  }

  const npxCmd = process.platform === 'win32' ? 'npx.cmd' : 'npx';
  const prebuildArgs = ['expo', 'prebuild', '--platform', 'android', '--no-install'];
  if (opts.clean || !fs.existsSync(androidDir)) {
    prebuildArgs.push('--clean');
  }
  runOrFail(npxCmd, prebuildArgs, { cwd: mobileDir, env });

  const gradlewCmd =
    process.platform === 'win32'
      ? path.join(androidDir, 'gradlew.bat')
      : path.join(androidDir, 'gradlew');

  if (process.platform !== 'win32') {
    fs.chmodSync(gradlewCmd, 0o755);
  }

  const gradleArgs = ['assembleRelease', '--no-daemon'];
  if (opts.abi) {
    gradleArgs.push(`-PreactNativeArchitectures=${opts.abi}`);
  }
  runOrFail(gradlewCmd, gradleArgs, { cwd: androidDir, env });

  const outputsDir = path.join(androidDir, 'app', 'build', 'outputs', 'apk', 'release');
  const signedApk = path.join(outputsDir, 'app-release.apk');
  const unsignedApk = path.join(outputsDir, 'app-release-unsigned.apk');
  const builtApk = fs.existsSync(signedApk) ? signedApk : unsignedApk;

  if (!fs.existsSync(builtApk)) {
    console.error(`Expected APK not found under ${outputsDir}`);
    process.exit(1);
  }

  const isUnsigned = path.basename(builtApk).includes('unsigned');
  const suffix = isUnsigned ? 'unsigned' : opts.debugSigned && !hasReleaseSigning ? 'debug-signed' : 'release';
  const outName = `openRunner-v${versionName}-${suffix}.apk`;
  fs.mkdirSync(artifactsDir, { recursive: true });
  const outApk = path.join(artifactsDir, outName);
  fs.copyFileSync(builtApk, outApk);

  const hash = sha256File(outApk);
  const sumsPath = path.join(artifactsDir, 'SHA256SUMS.txt');
  fs.writeFileSync(sumsPath, `${hash}  ${outName}\n`, 'utf8');

  if (!isUnsigned) {
    const apksigner = findBuildTool(androidHome, 'apksigner');
    if (apksigner) {
      runOrFail(apksigner, ['verify', '--min-sdk-version', '24', '--print-certs', outApk], {
        cwd: repoRoot,
        env,
      });
    }
    const zipalign = findBuildTool(androidHome, 'zipalign');
    if (zipalign) {
      runOrFail(zipalign, ['-c', '-P', '16', '4', outApk], { cwd: repoRoot, env });
    }
  }

  const sizeMb = (fs.statSync(outApk).size / (1024 * 1024)).toFixed(2);
  console.log('\n============================================================');
  console.log('Android release artifact ready:');
  console.log(`  APK:     ${outApk} (${sizeMb} MB)`);
  console.log(`  SHA-256: ${hash}`);
  console.log(`  Sums:    ${sumsPath}`);
  console.log('============================================================');
}

main();
