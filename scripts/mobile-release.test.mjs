import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const scripts = fileURLToPath(new URL('.', import.meta.url));
const desktop = [
  'FocusLoop-Setup-x64.exe',
  'FocusLoop-Setup-arm64.exe',
  'FocusLoop-Setup-arm64.dmg',
  'FocusLoop-Setup-x64.dmg',
  'focusloop-extension.zip',
];
function workspace(t) {
  const dir = mkdtempSync(join(tmpdir(), 'focusloop-release-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function file(dir, path, value = path) {
  const target = join(dir, 'artefacts', path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, value);
}
function fixtures(dir) {
  for (const name of desktop) {
    const folder = name.endsWith('.exe')
      ? 'windows-installers'
      : name.endsWith('.dmg')
        ? 'macos-installers'
        : 'extension-zip';
    file(dir, folder + '/' + name);
  }
  file(dir, 'mobile-android/FocusLoop-unsigned.apk');
  file(dir, 'mobile-ios/FocusLoop-unsigned.ipa');
  file(dir, 'unrelated/FocusLoop-Android.apk');
}
function run(dir, script, event, ref = 'refs/tags/v0.2.0') {
  return spawnSync('bash', [join(scripts, script)], {
    cwd: dir,
    encoding: 'utf8',
    env: { PATH: process.env.PATH, GITHUB_EVENT_NAME: event, GITHUB_REF: ref },
  });
}

for (const [event, apk] of [
  ['push', 'FocusLoop-Android.apk'],
  ['workflow_dispatch', 'FocusLoop-Android-rehearsal.apk'],
]) {
  test(event + ' selects only the expected signed APK and checksums every final file', (t) => {
    const dir = workspace(t);
    fixtures(dir);
    file(dir, 'signed-android/' + apk, 'signed');
    const result = run(dir, 'collect-release.sh', event);
    assert.equal(result.status, 0, result.stderr);
    const out = join(dir, 'dist');
    assert.deepEqual(
      readdirSync(out).sort(),
      [...desktop, apk, 'FocusLoop-iOS-unsigned.ipa', 'SHA256SUMS.txt'].sort(),
    );
    if (event === 'push') {
      const workflow = readFileSync(
        new URL('../.github/workflows/release.yml', import.meta.url),
        'utf8',
      );
      const published = [...workflow.matchAll(/^ +dist\/([^\s*]+)$/gm)].map((match) => match[1]);
      assert.deepEqual(published.sort(), readdirSync(out).sort());
    }
    assert.equal(readFileSync(join(out, apk), 'utf8'), 'signed');
    const hashes = readFileSync(join(out, 'SHA256SUMS.txt'), 'utf8').trim().split('\n');
    assert.equal(hashes.length, 7);
    const verify = spawnSync('sha256sum', ['-c', 'SHA256SUMS.txt'], { cwd: out });
    assert.equal(verify.status, 0);
  });
}

test('tags reject an unsigned APK, rehearsal APK or empty IPA', (t) => {
  const dir = workspace(t);
  fixtures(dir);
  file(dir, 'signed-android/FocusLoop-Android-rehearsal.apk');
  assert.notEqual(run(dir, 'collect-release.sh', 'push').status, 0);
  const other = workspace(t);
  fixtures(other);
  file(other, 'signed-android/FocusLoop-Android.apk');
  file(other, 'mobile-ios/FocusLoop-unsigned.ipa', '');
  assert.notEqual(run(other, 'collect-release.sh', 'push').status, 0);
});

test('missing release credentials cannot trigger test signing', (t) => {
  const dir = workspace(t);
  const result = run(dir, 'sign-android-release.sh', 'push');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /ANDROID_KEYSTORE_BASE64/);
  assert.notEqual(run(dir, 'sign-android-release.sh', 'push', 'refs/heads/main').status, 0);
});

test('a release tag drives the device version and both build numbers', (t) => {
  const dir = workspace(t);
  mkdirSync(join(dir, 'apps/mobile'), { recursive: true });
  const config = join(dir, 'apps/mobile/app.json');
  writeFileSync(config, JSON.stringify({ expo: { ios: {}, android: {} } }));
  const stamp = (ref) =>
    spawnSync(process.execPath, [join(scripts, 'set-mobile-version.mjs')], {
      cwd: dir,
      env: { GITHUB_REF: ref, GITHUB_RUN_NUMBER: '12' },
    });
  assert.equal(stamp('refs/tags/v0.2.0-alpha.3').status, 0);
  assert.deepEqual(JSON.parse(readFileSync(config, 'utf8')).expo, {
    version: '0.2.0',
    ios: { buildNumber: '13' },
    android: { versionCode: 13 },
  });
  assert.notEqual(stamp('refs/tags/vwrong').status, 0);
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ version: '0.3.0-rc.1' }));
  assert.equal(stamp('refs/heads/main').status, 0);
  assert.equal(JSON.parse(readFileSync(config, 'utf8')).expo.version, '0.3.0');
});
