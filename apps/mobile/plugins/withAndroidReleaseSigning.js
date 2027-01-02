/**
 * Expo Config Plugin: Android Release Signing & CI Version Injection
 *
 * Keeps Continuous Native Generation (CNG) intact — no committed android/ directory needed.
 * During `npx expo prebuild --platform android`, this plugin:
 *   1. Optionally overrides `version` and `android.versionCode` from CI env vars:
 *        OPENRUNNER_VERSION_NAME (e.g. "1.0.0")
 *        OPENRUNNER_VERSION_CODE (e.g. "10000")
 *   2. Appends an idempotent release signing block to android/app/build.gradle that reads:
 *        - Environment variables (GitHub Actions / CI):
 *            OPENRUNNER_UPLOAD_STORE_FILE
 *            OPENRUNNER_UPLOAD_STORE_PASSWORD
 *            OPENRUNNER_UPLOAD_KEY_ALIAS
 *            OPENRUNNER_UPLOAD_KEY_PASSWORD (optional for PKCS12; defaults to store password)
 *        - Or local gitignored file:
 *            apps/mobile/signing/keystore.properties
 *      If no release credentials are supplied, release builds stay unsigned unless
 *      OPENRUNNER_ALLOW_DEBUG_RELEASE_SIGNING=1 is explicitly set, preventing accidental
 *      publication of debug-signed APKs.
 */

const { withAppBuildGradle } = require('expo/config-plugins');

const MARKER_START = '// @openrunner-release-signing-start';
const MARKER_END = '// @openrunner-release-signing-end';

const GROOVY_SIGNING_BLOCK = `
${MARKER_START}
def openRunnerSigningProps = new Properties()
def openRunnerSigningFile = rootProject.file("../signing/keystore.properties")
if (openRunnerSigningFile.exists()) {
    openRunnerSigningFile.withInputStream { openRunnerSigningProps.load(it) }
}

def openRunnerStoreFile = System.getenv("OPENRUNNER_UPLOAD_STORE_FILE") ?: openRunnerSigningProps.getProperty("storeFile")
def openRunnerStorePassword = System.getenv("OPENRUNNER_UPLOAD_STORE_PASSWORD") ?: openRunnerSigningProps.getProperty("storePassword")
def openRunnerKeyAlias = System.getenv("OPENRUNNER_UPLOAD_KEY_ALIAS") ?: openRunnerSigningProps.getProperty("keyAlias")
def openRunnerKeyPassword = System.getenv("OPENRUNNER_UPLOAD_KEY_PASSWORD") ?: openRunnerSigningProps.getProperty("keyPassword") ?: openRunnerStorePassword
def openRunnerHasReleaseSigning = Boolean.valueOf(
    (openRunnerStoreFile != null && !openRunnerStoreFile.trim().isEmpty()) &&
    (openRunnerStorePassword != null && !openRunnerStorePassword.trim().isEmpty()) &&
    (openRunnerKeyAlias != null && !openRunnerKeyAlias.trim().isEmpty())
)
def openRunnerAnySigningInput = Boolean.valueOf(
    openRunnerSigningFile.exists() ||
    System.getenv("OPENRUNNER_UPLOAD_STORE_FILE") != null ||
    System.getenv("OPENRUNNER_UPLOAD_STORE_PASSWORD") != null ||
    System.getenv("OPENRUNNER_UPLOAD_KEY_ALIAS") != null
)
def openRunnerAllowUnsigned = System.getenv("OPENRUNNER_ALLOW_UNSIGNED_RELEASE") == "1"
def openRunnerAllowDebugRelease = System.getenv("OPENRUNNER_ALLOW_DEBUG_RELEASE_SIGNING") == "1"
if (openRunnerAnySigningInput && !openRunnerHasReleaseSigning && !openRunnerAllowUnsigned && !openRunnerAllowDebugRelease) {
    gradle.taskGraph.whenReady { taskGraph ->
        if (taskGraph.allTasks.any { it.name.toLowerCase().contains("release") }) {
            throw new GradleException(
                "Incomplete Android release signing configuration: expected non-empty storeFile, storePassword, and keyAlias. " +
                "Set OPENRUNNER_ALLOW_UNSIGNED_RELEASE=1 only for intentional unsigned test builds."
            )
        }
    }
}

android {
    signingConfigs {
        release {
            if (openRunnerHasReleaseSigning) {
                def rawFile = new File(openRunnerStoreFile)
                def candidate = rawFile
                if (!rawFile.isAbsolute()) {
                    def fromMobileRoot = rootProject.file("../" + openRunnerStoreFile)
                    candidate = fromMobileRoot.exists()
                        ? fromMobileRoot
                        : rootProject.file("../signing/" + openRunnerStoreFile)
                }
                storeFile candidate
                storePassword openRunnerStorePassword
                keyAlias openRunnerKeyAlias
                keyPassword openRunnerKeyPassword
            }
        }
    }
    buildTypes {
        release {
            if (openRunnerHasReleaseSigning) {
                signingConfig signingConfigs.release
            } else if (openRunnerAllowDebugRelease) {
                signingConfig signingConfigs.debug
            } else {
                signingConfig null
            }
        }
    }
    def openRunnerCmakeVersion = System.getenv("OPENRUNNER_CMAKE_VERSION")
    def openRunnerCmakeStaging = System.getenv("OPENRUNNER_CMAKE_STAGING_DIR")
    def openRunnerCmakeObjMax = System.getenv("OPENRUNNER_CMAKE_OBJECT_PATH_MAX")
    if (openRunnerCmakeObjMax != null && !openRunnerCmakeObjMax.trim().isEmpty()) {
        defaultConfig {
            externalNativeBuild {
                cmake {
                    arguments "-DCMAKE_OBJECT_PATH_MAX=" + openRunnerCmakeObjMax.trim()
                }
            }
        }
    }
    if ((openRunnerCmakeVersion != null && !openRunnerCmakeVersion.trim().isEmpty()) || (openRunnerCmakeStaging != null && !openRunnerCmakeStaging.trim().isEmpty())) {
        externalNativeBuild {
            cmake {
                if (openRunnerCmakeVersion != null && !openRunnerCmakeVersion.trim().isEmpty()) {
                    version openRunnerCmakeVersion.trim()
                }
                if (openRunnerCmakeStaging != null && !openRunnerCmakeStaging.trim().isEmpty()) {
                    buildStagingDirectory file(openRunnerCmakeStaging.trim())
                }
            }
        }
    }
}
${MARKER_END}
`;

const KOTLIN_SIGNING_BLOCK = `
${MARKER_START}
val openRunnerSigningProps = java.util.Properties()
val openRunnerSigningFile = rootProject.file("../signing/keystore.properties")
if (openRunnerSigningFile.exists()) {
    openRunnerSigningFile.inputStream().use { openRunnerSigningProps.load(it) }
}

val openRunnerStoreFile = System.getenv("OPENRUNNER_UPLOAD_STORE_FILE")
    ?: openRunnerSigningProps.getProperty("storeFile")
val openRunnerStorePassword = System.getenv("OPENRUNNER_UPLOAD_STORE_PASSWORD")
    ?: openRunnerSigningProps.getProperty("storePassword")
val openRunnerKeyAlias = System.getenv("OPENRUNNER_UPLOAD_KEY_ALIAS")
    ?: openRunnerSigningProps.getProperty("keyAlias")
val openRunnerKeyPassword = System.getenv("OPENRUNNER_UPLOAD_KEY_PASSWORD")
    ?: openRunnerSigningProps.getProperty("keyPassword")
    ?: openRunnerStorePassword
val openRunnerHasReleaseSigning =
    !openRunnerStoreFile.isNullOrBlank() &&
    !openRunnerStorePassword.isNullOrBlank() &&
    !openRunnerKeyAlias.isNullOrBlank()
val openRunnerAnySigningInput =
    openRunnerSigningFile.exists() ||
    System.getenv("OPENRUNNER_UPLOAD_STORE_FILE") != null ||
    System.getenv("OPENRUNNER_UPLOAD_STORE_PASSWORD") != null ||
    System.getenv("OPENRUNNER_UPLOAD_KEY_ALIAS") != null
val openRunnerAllowUnsigned = System.getenv("OPENRUNNER_ALLOW_UNSIGNED_RELEASE") == "1"
val openRunnerAllowDebugRelease = System.getenv("OPENRUNNER_ALLOW_DEBUG_RELEASE_SIGNING") == "1"
if (openRunnerAnySigningInput && !openRunnerHasReleaseSigning && !openRunnerAllowUnsigned && !openRunnerAllowDebugRelease) {
    gradle.taskGraph.whenReady {
        if (allTasks.any { it.name.lowercase().contains("release") }) {
            throw org.gradle.api.GradleException(
                "Incomplete Android release signing configuration: expected non-empty storeFile, storePassword, and keyAlias. " +
                "Set OPENRUNNER_ALLOW_UNSIGNED_RELEASE=1 only for intentional unsigned test builds."
            )
        }
    }
}

android {
    signingConfigs {
        create("openRunnerRelease") {
            if (openRunnerHasReleaseSigning) {
                val rawFile = java.io.File(openRunnerStoreFile!!)
                val resolved = if (rawFile.isAbsolute) {
                    rawFile
                } else {
                    val fromMobileRoot = rootProject.file("../$openRunnerStoreFile")
                    if (fromMobileRoot.exists()) fromMobileRoot else rootProject.file("../signing/$openRunnerStoreFile")
                }
                storeFile = resolved
                storePassword = openRunnerStorePassword
                keyAlias = openRunnerKeyAlias
                keyPassword = openRunnerKeyPassword
            }
        }
    }
    buildTypes {
        getByName("release") {
            signingConfig = when {
                openRunnerHasReleaseSigning -> signingConfigs.getByName("openRunnerRelease")
                openRunnerAllowDebugRelease -> signingConfigs.getByName("debug")
                else -> null
            }
        }
    }
    val openRunnerCmakeVersion = System.getenv("OPENRUNNER_CMAKE_VERSION")?.trim()
    val openRunnerCmakeStaging = System.getenv("OPENRUNNER_CMAKE_STAGING_DIR")?.trim()
    val openRunnerCmakeObjMax = System.getenv("OPENRUNNER_CMAKE_OBJECT_PATH_MAX")?.trim()
    if (!openRunnerCmakeObjMax.isNullOrEmpty()) {
        defaultConfig {
            externalNativeBuild {
                cmake {
                    arguments("-DCMAKE_OBJECT_PATH_MAX=$openRunnerCmakeObjMax")
                }
            }
        }
    }
    if (!openRunnerCmakeVersion.isNullOrEmpty() || !openRunnerCmakeStaging.isNullOrEmpty()) {
        externalNativeBuild {
            cmake {
                if (!openRunnerCmakeVersion.isNullOrEmpty()) {
                    version = openRunnerCmakeVersion
                }
                if (!openRunnerCmakeStaging.isNullOrEmpty()) {
                    buildStagingDirectory = file(openRunnerCmakeStaging)
                }
            }
        }
    }
}
${MARKER_END}
`;

function stripExistingBlock(contents) {
  const startIdx = contents.indexOf(MARKER_START);
  const endIdx = contents.indexOf(MARKER_END);
  if (startIdx === -1 || endIdx === -1 || endIdx < startIdx) {
    return contents;
  }
  const before = contents.slice(0, startIdx).trimEnd();
  const after = contents.slice(endIdx + MARKER_END.length).trimStart();
  return after ? `${before}\n\n${after}` : `${before}\n`;
}

/**
 * @param {import('expo/config').ExpoConfig} config
 */
function withAndroidReleaseSigning(config) {
  const nextConfig = {
    ...config,
    android: { ...(config.android ?? {}) },
  };

  if (process.env.OPENRUNNER_VERSION_NAME) {
    nextConfig.version = process.env.OPENRUNNER_VERSION_NAME.trim();
  }

  if (process.env.OPENRUNNER_VERSION_CODE) {
    const parsed = Number.parseInt(process.env.OPENRUNNER_VERSION_CODE.trim(), 10);
    if (!Number.isInteger(parsed) || parsed < 1) {
      throw new Error(
        `Invalid OPENRUNNER_VERSION_CODE="${process.env.OPENRUNNER_VERSION_CODE}". Must be a positive integer.`,
      );
    }
    nextConfig.android.versionCode = parsed;
  }

  return withAppBuildGradle(nextConfig, (mod) => {
    const clean = stripExistingBlock(mod.modResults.contents);
    const block = mod.modResults.language === 'kt' ? KOTLIN_SIGNING_BLOCK : GROOVY_SIGNING_BLOCK;
    mod.modResults.contents = `${clean.trimEnd()}\n${block}`;
    return mod;
  });
}

module.exports = withAndroidReleaseSigning;
