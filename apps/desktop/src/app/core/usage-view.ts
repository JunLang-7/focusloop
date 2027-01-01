import { type UsageSnapshot, usageExecutable, usageSiteName } from '@focusloop/shared-types';

export function usageKey(kind: string, input: string, minutes: number): string | null {
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) return null;
  if (kind === 'group:browsers' || kind === 'group:douyin') return kind;
  const name = input.trim().toLowerCase();
  if (kind === 'app' && /^[^<>:"/\\|?*\p{Cc}]+\.exe$/u.test(name))
    return 'app:' + usageExecutable(name);
  if (
    kind === 'site' &&
    name.length <= 253 &&
    name.split('.').every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))
  ) {
    return usageSiteName(name) === name ? 'site:' + name : null;
  }
  return null;
}

export function usageRows(snapshot: UsageSnapshot) {
  const {
    usedMs,
    settings: { limits },
  } = snapshot;
  const keys = new Set(['group:browsers', 'group:douyin', ...Object.keys(limits)]);
  const totals = new Map<string, number>();
  for (const [key, ms] of Object.entries(usedMs)) {
    let covered = false;
    if (key.startsWith('site:')) {
      const labels = key.slice(5).split('.');
      for (let i = 1; i < labels.length; i++) {
        const parent = 'site:' + labels.slice(i).join('.');
        if (limits[parent] === undefined) continue;
        totals.set(parent, (totals.get(parent) ?? 0) + ms);
        covered = true;
      }
    }
    if (!covered) keys.add(key);
    totals.set(key, (totals.get(key) ?? 0) + ms);
  }
  const ranked = [...keys].sort((a, b) => (totals.get(b) ?? 0) - (totals.get(a) ?? 0));
  return ranked.map((key) => {
    const seconds = Math.floor((totals.get(key) ?? 0) / 1000);
    const base = limits[key];
    const limit = base ? Math.min(1440, base + (snapshot.extraMinutes?.[key] ?? 0)) : undefined;
    return { key, limit, min: Math.floor(seconds / 60), sec: seconds % 60 };
  });
}

export function remainingSeconds(row: { limit?: number | undefined; min: number; sec: number }) {
  return row.limit === undefined ? null : Math.max(0, row.limit * 60 - row.min * 60 - row.sec);
}

/** Peers share only group totals. Never infer a remote browser or executable. */
export function douyinBreakdown(used: UsageSnapshot['usedMs']) {
  const app = used['app:douyin.exe'] ?? 0;
  const web = used['site:douyin.com'] ?? 0;
  const remote = Math.max(0, (used['group:douyin'] ?? 0) - app - web);
  return { app, web, remote };
}

/** Old executable aliases never accrued time. Only move a rule after confirmation. */
export function aliasTarget(key: string): string | null {
  if (!key.startsWith('app:') && !key.startsWith('site:')) return null;
  const target = usageKey(key.split(':')[0]!, key.slice(key.indexOf(':') + 1), 1);
  if (target === key) return null;
  if (!target && key.startsWith('site:') && usageSiteName(key.slice(5)) === 'douyin.com')
    return 'site:douyin.com';
  return target;
}
export function repairAlias(limits: Record<string, number>, key: string) {
  const target = aliasTarget(key);
  if (!target || limits[target] !== undefined || !limits[key]) return null;
  const result = { ...limits, [target]: limits[key] };
  delete result[key];
  return result;
}
