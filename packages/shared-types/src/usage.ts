/** Daily limits in minutes, keyed by app, site or group. */
export interface UsageSettings {
  enabled: boolean;
  limits: Record<string, number>;
}

/** Local foreground totals. Groups overlap the individual rows. */
export interface UsageSnapshot {
  settings: UsageSettings;
  day: string;
  hasHistory?: boolean;
  usedMs: Record<string, number>;
  extraMinutes?: Record<string, number>;
  status: string;
  sharing?: boolean;
  peerConnected?: boolean;
  connectedBrowsers: string[];
}

export const douyinDomains = [
  'douyin.com',
  'iesdouyin.com',
  'douyinvod.com',
  'douyincdn.com',
] as const;

export function usageExecutable(value: string): string {
  const name = value
    .trim()
    .toLowerCase()
    .replace(/^.*[\\/]/, '');
  if (!name) return '';
  if (name === 'edge' || name === 'edge.exe') return 'msedge.exe';
  if (/^(douyin|抖音)(\.exe)?$/.test(name)) return 'douyin.exe';
  return name.endsWith('.exe') ? name : name + '.exe';
}

export function usageSiteName(host: string): string {
  const name = host.trim().toLowerCase().replace(/\.$/, '');
  if (!/^[a-z0-9_-]+(\.[a-z0-9_-]+)*$/.test(name)) return '';
  return douyinDomains.some((domain) => name === domain || name.endsWith('.' + domain))
    ? 'douyin.com'
    : name;
}
