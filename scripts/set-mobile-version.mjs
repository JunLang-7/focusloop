import { readFileSync, writeFileSync } from 'node:fs';

// E.g. v0.2.0-alpha.2 maps to a numeric iOS marketing version. The workflow run
// number distinguishes prereleases of the same version and makes APK upgrades ordered.
const ref = process.env.GITHUB_REF ?? '';
const version = ref.startsWith('refs/tags/v')
  ? ref.slice('refs/tags/v'.length)
  : JSON.parse(readFileSync('package.json', 'utf8')).version;
const core = /^(\d+\.\d+\.\d+)(?:[-+].+)?$/.exec(version)?.[1];
const build = Number(process.env.GITHUB_RUN_NUMBER) + 1; // standalone builds started at 1
if (!core || !Number.isSafeInteger(build) || build < 2 || build > 2100000000) {
  throw new Error('Expected a semantic release version and a valid workflow run number');
}
const file = 'apps/mobile/app.json';
const config = JSON.parse(readFileSync(file, 'utf8'));
config.expo.version = core;
config.expo.ios.buildNumber = String(build);
config.expo.android.versionCode = build;
writeFileSync(file, JSON.stringify(config, null, 2) + '\n');
