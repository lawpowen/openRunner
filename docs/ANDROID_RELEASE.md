# Android Signed APK & GitHub Releases Guide

openRunner distributes signed Android APKs directly via **GitHub Releases** alongside `SHA256SUMS.txt` checksums — no Google Play or App Store required.

Because openRunner uses Expo Continuous Native Generation (**CNG**), the `apps/mobile/android/` directory is never committed to git. Instead, `apps/mobile/plugins/withAndroidReleaseSigning.js` injects release signing and version metadata cleanly during `expo prebuild`.

---

## 1. One-Time Setup: Generate Your Release Keystore

Android identifies an app's publisher by its signing certificate. **Back up your keystore immediately** — if you lose it, existing users cannot install future APK updates on top of their current installation without uninstalling first.

```bash
npm run android:keystore:init
```

This creates two gitignored files in `apps/mobile/signing/`:
- `openrunner-release.keystore` (4096-bit RSA PKCS12 keystore, valid 10,000 days)
- `keystore.properties` (local Gradle signing configuration)

---

## 2. Configure GitHub Actions Secrets (for Automated Releases)

In your GitHub repository, go to **Settings -> Secrets and variables -> Actions -> New repository secret** and add these 4 secrets:

| Secret Name | Value |
| :--- | :--- |
| `ANDROID_KEYSTORE_BASE64` | Base64-encoded contents of `apps/mobile/signing/openrunner-release.keystore` |
| `ANDROID_KEYSTORE_PASSWORD` | `storePassword` from `apps/mobile/signing/keystore.properties` |
| `ANDROID_KEY_ALIAS` | `keyAlias` (default: `openrunner-release`) |
| `ANDROID_KEY_PASSWORD` | `keyPassword` (same as `storePassword` for PKCS12) |

### How to Base64-Encode Your Keystore

**Windows (PowerShell):**

```powershell
[Convert]::ToBase64String([IO.File]::ReadAllBytes("apps/mobile/signing/openrunner-release.keystore")) | Set-Clipboard
```

**macOS / Linux:**

```bash
base64 -i apps/mobile/signing/openrunner-release.keystore | tr -d '\n'
```

---

## 3. Publish a Release on GitHub

### Option A: Push a SemVer Tag (Recommended)

1. Update `CHANGELOG.md` and bump `version` in `apps/mobile/app.json` (optional — CI also injects the tag version into the APK automatically).
2. Create and push a version tag:

```bash
git tag v1.0.0
git push origin v1.0.0
```

GitHub Actions (`.github/workflows/release-android.yml`) will automatically:
1. Run all `@openrunner/core` unit tests and full workspace TypeScript checks.
2. Decode the keystore from `ANDROID_KEYSTORE_BASE64` into a temporary file (cleaned up after the job).
3. Compute `versionName` (`1.0.0`) and monotonic `versionCode` (`MAJOR * 10000 + MINOR * 100 + PATCH` -> `10000`; prereleases reserve the same scheme or can be overridden via manual dispatch).
4. Run `npx expo prebuild --platform android --clean` and `./gradlew assembleRelease`.
5. Verify the APK signature using Android `apksigner`.
6. Generate `SHA256SUMS.txt` and publish the **GitHub Release** with:
   - `openRunner-v1.0.0-release.apk`
   - `SHA256SUMS.txt`
   - Auto-generated release notes + SHA-256 verification instructions.

### Option B: Manual Dry-Run / Prerelease (`workflow_dispatch`)

Go to **Actions -> Release Android APK -> Run workflow** in GitHub to build a specific tag/version, optionally marking it as a prerelease or draft (or building an unsigned artifact if secrets are not configured yet).

---

## 4. Build a Signed Release APK Locally

Prerequisites: **Node.js >= 20**, **JDK 17** (`JAVA_HOME`), and **Android SDK** (`ANDROID_HOME`).

```bash
# Signed release APK (uses apps/mobile/signing/keystore.properties)
npm run android:release

# Clean prebuild + explicit version
node scripts/build-android-release.mjs --clean --version 1.0.0 --version-code 10000

# Unsigned test build (no keystore required)
node scripts/build-android-release.mjs --unsigned
```

Outputs are written to `release-artifacts/` (gitignored):
- `release-artifacts/openRunner-vX.Y.Z-release.apk`
- `release-artifacts/SHA256SUMS.txt`

---

## 5. Verify an APK Before Installing

Users and maintainers can verify download integrity and signing certificate fingerprints:

```bash
# Verify SHA-256 checksum
sha256sum -c SHA256SUMS.txt

# Inspect APK signature certificate (requires Android build-tools)
apksigner verify --print-certs openRunner-v1.0.0-release.apk
```
