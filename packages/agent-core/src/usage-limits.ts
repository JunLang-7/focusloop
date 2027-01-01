import type { UsageSettings } from '@focusloop/shared-types';

const browsers = new Set([
  'chrome.exe',
  'msedge.exe',
  'firefox.exe',
  'brave.exe',
  'opera.exe',
  'opera_gx.exe',
  'vivaldi.exe',
  'iexplore.exe',
  'chromium.exe',
  'browser.exe',
  'arc.exe',
  'zen.exe',
  'waterfox.exe',
  'librewolf.exe',
  'qqbrowser.exe',
  '360se.exe',
  '360chrome.exe',
  'sogouexplorer.exe',
  'ucbrowser.exe',
  'maxthon.exe',
  'baidubrowser.exe',
]);
const protectedApps = new Set([
  'system.exe',
  'explorer.exe',
  'taskmgr.exe',
  'dwm.exe',
  'winlogon.exe',
  'csrss.exe',
  'svchost.exe',
  'sihost.exe',
  'logonui.exe',
  'lockapp.exe',
  'shellexperiencehost.exe',
  'startmenuexperiencehost.exe',
  'searchhost.exe',
  'searchapp.exe',
  'systemsettings.exe',
  'applicationframehost.exe',
  'securityhealthsystray.exe',
  'textinputhost.exe',
  'sechealthui.exe',
  'credentialuibroker.exe',
  'runtimebroker.exe',
  'osk.exe',
  'magnify.exe',
  'narrator.exe',
  'utilman.exe',
  'consent.exe',
  'focusloop.exe',
]);
const douyinDomains = ['douyin.com', 'iesdouyin.com', 'douyinvod.com', 'douyincdn.com'];

function executable(value: string): string {
  const name = value
    .trim()
    .toLowerCase()
    .replace(/^.*[\\/]/, '');
  if (!name) return '';
  if (name === 'edge' || name === 'edge.exe') return 'msedge.exe';
  if (/^(douyin|抖音)(\.exe)?$/.test(name)) return 'douyin.exe';
  return name.endsWith('.exe') ? name : name + '.exe';
}

function siteName(host: string): string {
  const name = host.trim().toLowerCase().replace(/\.$/, '');
  if (!/^[a-z0-9_-]+(\.[a-z0-9_-]+)*$/.test(name)) return '';
  return douyinDomains.some((domain) => name === domain || name.endsWith('.' + domain))
    ? 'douyin.com'
    : name;
}

type Totals = Record<string, number>;

export function addUsage(usedMs: Totals, exe: string, host: string, ms: number): void {
  const app = executable(exe);
  if (!app || !Number.isFinite(ms) || ms <= 0) return;
  function add(key: string) {
    usedMs[key] = (usedMs[key] ?? 0) + ms;
  }
  add('app:' + app);
  if (app === 'douyin.exe') add('group:douyin');
  if (!browsers.has(app)) return;
  add('group:browsers');
  const site = siteName(host);
  if (site) add('site:' + site);
  if (site === 'douyin.com') add('group:douyin');
}

function totalFor(usedMs: Totals, key: string): number {
  let total = usedMs[key] ?? 0;
  if (key.startsWith('site:')) {
    const suffix = '.' + key.slice(5);
    for (const [host, ms] of Object.entries(usedMs)) {
      if (host.startsWith('site:') && host.endsWith(suffix)) total += ms;
    }
  }
  return total;
}

export function reached(settings: UsageSettings, usedMs: Totals, key: string): boolean {
  const minutes = settings.limits[key] ?? 0;
  return (
    settings.enabled && minutes >= 1 && minutes <= 1440 && totalFor(usedMs, key) >= minutes * 60000
  );
}

export function crossedUsageWarning(minutes: number, previous: number, total: number): boolean {
  if (minutes < 1 || minutes > 1440) return false;
  const budget = minutes * 60000;
  const threshold = budget - Math.min(60000, budget / 2);
  return total < budget && total >= threshold && previous < threshold;
}

/** One alert per crossing, including when several nested budgets cross together. */
export function recordUsage(
  settings: UsageSettings,
  usedMs: Totals,
  exe: string,
  host: string,
  ms: number,
  remote?: Totals,
): boolean {
  if (!settings.enabled) return false;
  const delta: Totals = {};
  addUsage(delta, exe, host, ms);
  for (const [key, value] of Object.entries(delta)) usedMs[key] = (usedMs[key] ?? 0) + value;
  return Object.entries(settings.limits).some(([key, minutes]) => {
    const added = totalFor(delta, key);
    if (!added) return false;
    const total = totalFor(usedMs, key) + (remote?.[key] ?? 0);
    return crossedUsageWarning(minutes, total - added, total);
  });
}

export function limitedApp(settings: UsageSettings, usedMs: Totals, exe: string): boolean {
  const app = executable(exe);
  if (!app || protectedApps.has(app)) return false;
  return (
    reached(settings, usedMs, 'app:' + app) ||
    (app === 'douyin.exe' && reached(settings, usedMs, 'group:douyin')) ||
    (browsers.has(app) && reached(settings, usedMs, 'group:browsers'))
  );
}

export function blockedSites(settings: UsageSettings, usedMs: Totals, browser: string): string[] {
  if (!settings.enabled) return [];
  if (limitedApp(settings, usedMs, browser)) return ['*'];
  const blocked = new Set<string>();
  for (const key of Object.keys(settings.limits)) {
    if (!reached(settings, usedMs, key)) continue;
    const site = key.startsWith('site:') ? siteName(key.slice(5)) : '';
    if (key === 'group:douyin' || site === 'douyin.com') {
      for (const domain of douyinDomains) blocked.add(domain);
    } else if (site) blocked.add(site);
  }
  return [...blocked];
}

/** A single foreground interval is counted once, even when several rules match. */
export interface UsageInterval {
  appId: string;
  browser: boolean;
  hostname?: string;
  active: boolean;
  durationMs: number;
}

export type UsageTarget =
  { kind: 'app'; id: string } | { kind: 'browsers' } | { kind: 'site'; domain: string };

function matches(target: UsageTarget, interval: UsageInterval): boolean {
  if (target.kind === 'app') return !!target.id && target.id === interval.appId;
  if (!interval.browser) return false;
  if (target.kind === 'browsers') return true;
  const host = interval.hostname?.toLowerCase().replace(/\.$/, '');
  const domain = target.domain.trim().toLowerCase().replace(/\.$/, '');
  return !!domain && !!host && (host === domain || host.endsWith('.' + domain));
}

/** Evaluate one daily group budget against already deduplicated, day-bounded samples. */
export function usageBudget(
  targets: readonly UsageTarget[],
  limitMs: number,
  intervals: readonly UsageInterval[],
) {
  if (!Number.isSafeInteger(limitMs) || limitMs <= 0) throw new RangeError('Invalid budget');
  let usedMs = 0;
  for (const interval of intervals) {
    if (!interval.active || !Number.isSafeInteger(interval.durationMs) || interval.durationMs <= 0)
      continue;
    if (targets.some((target) => matches(target, interval))) usedMs += interval.durationMs;
  }
  return { usedMs, remainingMs: Math.max(0, limitMs - usedMs), reached: usedMs >= limitMs };
}
