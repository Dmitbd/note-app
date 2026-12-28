import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const { version, android } = JSON.parse(readFileSync('app.json', 'utf8')).expo;
if (!Number.isSafeInteger(android.versionCode) || android.versionCode < 1 || !/^\d+\.\d+\.\d+$/.test(version))
  throw Error('Review release version');

function put(path, contents) {
  path = 'android/' + path;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, contents + '\n');
}

function patch(path, transform) {
  const source = readFileSync('android/' + path, 'utf8').replaceAll('\r\n', '\n');
  put(path, transform(source).trimEnd());
}

// Decide when Gradle runs. Prebuild must neither read signing secrets nor bake them into the project.
const signing = `def notesKey = System.getenv("NOTES_KEY")
def notesPassword = System.getenv("NOTES_PASSWORD")
def signNotes = notesKey != null || notesPassword != null
if (signNotes && (!notesKey?.trim() || !notesPassword?.trim())) {
    throw new GradleException("Set both NOTES_KEY and NOTES_PASSWORD, or unset both for an unsigned APK")
}
if (project.hasProperty("android.injected.signing.store.file") ||
        (signNotes && new File(notesKey).name.equalsIgnoreCase("debug.keystore"))) {
    throw new GradleException("Use only the Notes release keystore")
}`;

const production = `        if (signNotes) {
            production {
                storeFile file(notesKey)
                storePassword notesPassword
                keyAlias "notes"
                keyPassword notesPassword
            }
        }`;

const debugType = `        debug {
            applicationIdSuffix ".dev"
            signingConfig signingConfigs.debug
        }`;
const releaseType = `        release {
            debuggable = false
            if (signNotes) {
                signingConfig = signingConfigs.production
            } else {
                signingConfig = null
            }`;

patch('app/build.gradle', (s) => {
  // Expo's template signs release with its debug key. Refuse an unfamiliar template.
  if (!s.includes(signing)) {
    s = s
      .replace(/^android \{$/m, signing + '\n\nandroid {')
      .replace(/^    signingConfigs \{$/m, '    signingConfigs {\n' + production)
      .replace(
        /^        debug \{\n            signingConfig signingConfigs\.debug\n        \}\n        release \{\n(?:            \/\/[^\n]*\n)*            signingConfig signingConfigs\.debug$/m,
        debugType + '\n' + releaseType,
      );
  }
  if (!s.includes(signing) || !s.includes('    signingConfigs {\n' + production) ||
      !s.includes('    buildTypes {\n' + debugType + '\n' + releaseType) ||
      s.match(/^\s*signingConfig\b/gm)?.length !== 3 ||
      s.match(/^\s*debuggable\b/gm)?.length !== 1)
    throw Error('Unexpected Android signing configuration. Review the clean Expo prebuild.');

  s = s
    .replace('minSdkVersion rootProject.ext.minSdkVersion', 'minSdkVersion 30')
    .replace(/^        versionCode .+$/m, `        versionCode = (project.findProperty('notesVersionCode') ?: '${android.versionCode}').toInteger()`)
    .replace(/^        versionName .+$/m, `        versionName = (project.findProperty('notesVersionName') ?: '${version}')`);
  if (!s.includes('        minSdkVersion 30\n') ||
      !s.includes("project.findProperty('notesVersionCode')") ||
      !s.includes("project.findProperty('notesVersionName')"))
    throw Error('Review the Android SDK and version configuration');

  // Keep the Android SDK's Ninja codegen paths below MAX_PATH on Windows.
  return s.includes('CMAKE_OBJECT_PATH_MAX')
    ? s.replace(/-DCMAKE_OBJECT_PATH_MAX=\d+/, '-DCMAKE_OBJECT_PATH_MAX=240')
    : s.replace('    defaultConfig {', `    defaultConfig {
        externalNativeBuild {
            cmake {
                arguments "-DCMAKE_OBJECT_PATH_MAX=240", "-DCMAKE_JOB_POOLS=compile=2", "-DCMAKE_JOB_POOL_COMPILE=compile"
            }
        }`);
});
patch('gradle.properties', (s) =>
  s
    .replace(/^reactNativeArchitectures=.*/m, 'reactNativeArchitectures=arm64-v8a,x86_64')
    .replace('MaxMetaspaceSize=512m', 'MaxMetaspaceSize=1024m')
    .replace('android.enableMinifyInReleaseBuilds=true', 'android.enableMinifyInReleaseBuilds=false')
    .replace('org.gradle.parallel=true', 'org.gradle.parallel=false')
    .replace('EX_DEV_CLIENT_NETWORK_INSPECTOR=true', 'EX_DEV_CLIENT_NETWORK_INSPECTOR=false'),
);
patch('gradle/wrapper/gradle-wrapper.properties', (s) =>
  s.replace(/^networkTimeout=.*/m, 'networkTimeout=120000'),
);
patch('app/src/main/AndroidManifest.xml', (s) => {
  s = s.replaceAll(/@mipmap\/ic_launcher(?:_round)?/g, '@drawable/notes_launcher');
  if (!s.includes('dataExtractionRules'))
    s = s.replace(
      'android:allowBackup="false"',
      'android:allowBackup="false" android:fullBackupContent="false" android:dataExtractionRules="@xml/data_extraction_rules"',
    );
  if (!s.includes('android:allowBackup="false"') || s.includes('android:debuggable="true"'))
    throw Error('Review Android manifest backup and debug flags');
  return s;
});
const excludes = [
  'root',
  'file',
  'database',
  'sharedpref',
  'external',
  'device_root',
  'device_file',
  'device_database',
  'device_sharedpref',
]
  .map((domain) => '<exclude domain="' + domain + '" path="."/>')
  .join('');
put(
  'app/src/main/res/xml/data_extraction_rules.xml',
  '<data-extraction-rules><cloud-backup>' +
    excludes +
    '</cloud-backup><device-transfer>' +
    excludes +
    '</device-transfer></data-extraction-rules>',
);
put(
  'app/src/release/AndroidManifest.xml',
  `<manifest xmlns:android="http://schemas.android.com/apk/res/android" xmlns:tools="http://schemas.android.com/tools">
  <uses-permission android:name="android.permission.INTERNET" tools:node="remove"/>
  <uses-permission android:name="android.permission.ACCESS_NETWORK_STATE" tools:node="remove"/>
  <uses-permission android:name="android.permission.RECORD_AUDIO" tools:node="remove"/>
  <application android:usesCleartextTraffic="false" />
</manifest>`,
);
put(
  'app/src/main/res/drawable/notes_launcher.xml',
  `<vector xmlns:android="http://schemas.android.com/apk/res/android" android:width="96dp" android:height="96dp" android:viewportWidth="96" android:viewportHeight="96">
  <path android:fillColor="#4B6A51" android:pathData="M24,0 H72 Q96,0 96,24 V72 Q96,96 72,96 H24 Q0,96 0,72 V24 Q0,0 24,0"/>
  <group android:rotation="-5" android:pivotX="48" android:pivotY="48">
    <path android:fillColor="#ffffff" android:pathData="M31,21 H65 Q71,21 71,27 V69 Q71,75 65,75 H31 Q25,75 25,69 V27 Q25,21 31,21"/>
    <path android:strokeWidth="4.6" android:strokeLineCap="round" android:strokeColor="#4B6A51" android:pathData="M36,36 H60 M36,48 H60 M36,60 H50"/>
  </group>
</vector>`,
);
