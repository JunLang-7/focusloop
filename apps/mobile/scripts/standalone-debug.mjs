// React Native normally skips the JS bundle for Debug. Android's own debuggable
// flag and debug signing stay enabled while Metro and developer support are off.
function replaceOnce(source, pattern, replacement) {
  if ([...source.matchAll(pattern)].length !== 1)
    throw new Error('Unexpected Expo template: ' + pattern);
  return source.replace(pattern, replacement);
}

export function standaloneFiles({ gradle, application, strings, manifest }) {
  const bundled = replaceOnce(gradle, /^react \{/gm, '$&\n    debuggableVariants = []');
  return {
    gradle: replaceOnce(
      bundled,
      /buildTypes \{\s*debug \{/g,
      '$&\n            applicationIdSuffix ".debug"\n            versionNameSuffix "-debug"',
    ),
    application: replaceOnce(
      application,
      /ExpoReactHostFactory\.getDefaultReactHost\(/g,
      '$&\n      useDevSupport = false,',
    ),
    strings: replaceOnce(
      strings,
      /<string name="app_name">[^<]*<\/string>/g,
      '<string name="app_name">FocusLoop Debug</string>',
    ),
    manifest: manifest.replace(
      /<uses-permission android:name="android\.permission\.SYSTEM_ALERT_WINDOW"\s*\/>/g,
      '',
    ),
  };
}
