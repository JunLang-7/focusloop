import assert from 'node:assert/strict';
import { test } from 'vitest';
import { standaloneFiles } from './standalone-debug.mjs';

const files = {
  gradle:
    'react {\n}\nandroid {\n    buildTypes {\n        debug {\n            signingConfig signingConfigs.debug\n        }\n        release {\n        }\n    }\n}',
  application:
    'ExpoReactHostFactory.getDefaultReactHost(\n      context = applicationContext,\n      packageList = packages\n    )',
  strings: '<resources><string name="app_name">FocusLoop</string></resources>',
  manifest:
    '<manifest><uses-permission android:name="android.permission.SYSTEM_ALERT_WINDOW"/></manifest>',
};

test('debug keeps native debugging and bundles JS without Metro in an independent app', () => {
  const output = standaloneFiles(files);
  assert.match(output.gradle, /debuggableVariants = \[\]/);
  assert.match(output.gradle, /buildTypes \{\s*debug \{\s*applicationIdSuffix "\.debug"/);
  assert.match(output.gradle, /signingConfig signingConfigs.debug/);
  assert.match(output.gradle, /release \{\s*\}/);
  assert.match(output.application, /useDevSupport = false/);
  assert.match(output.strings, />FocusLoop Debug</);
  assert.doesNotMatch(output.manifest, /SYSTEM_ALERT_WINDOW/);
});

test('a changed or ambiguous Expo template fails before compiling a Metro-dependent app', () => {
  for (const key of ['application', 'gradle', 'strings']) {
    assert.throws(() => standaloneFiles({ ...files, [key]: '' }));
    assert.throws(() => standaloneFiles({ ...files, [key]: files[key].repeat(2) }));
  }
});
