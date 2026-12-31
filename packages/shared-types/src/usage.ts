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
