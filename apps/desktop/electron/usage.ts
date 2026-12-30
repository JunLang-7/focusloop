import { recordUsage, blockedSites, limitedApp, reached } from '@focusloop/agent-core';
import type { UsageSettings, UsageSnapshot } from '@focusloop/shared-types';
import { watchForeground } from './windows-usage';

export interface UsageController {
  snapshot(): UsageSnapshot;
  configure(settings: UsageSettings): UsageSnapshot;
  clear(): UsageSnapshot;
  extend(key: string): UsageSnapshot;
  reset?(): void;
  browser(browser: string, host: string): string[];
  dispose(): void;
}

interface Store {
  getMeta(key: string): string | null;
  setMeta(key: string, value: string): void;
}

const PREF = 'usage-settings-v1';
const TOTALS = 'usage-today-v1';
const off = (): UsageSettings => ({ enabled: false, limits: {} });
const dayOf = (t: number) => {
  const d = new Date(t);
  return [
    d.getFullYear(),
    String(d.getMonth() + 1).padStart(2, '0'),
    String(d.getDate()).padStart(2, '0'),
  ].join('-');
};

/** Own the single Windows foreground clock. Browser heartbeats only annotate its samples. */
export function createUsage(
  store: Store,
  watch = watchForeground,
  now = Date.now,
  supported = process.platform === 'win32',
  warn?: () => void,
): UsageController {
  let settings = off();
  let day = dayOf(now());
  let usedMs: Record<string, number> = {};
  let extraMinutes: Record<string, number> = {};
  function effective() {
    const limits = { ...settings.limits };
    for (const [key, extra] of Object.entries(extraMinutes)) {
      const base = limits[key];
      if (base && Number.isSafeInteger(extra) && extra > 0)
        limits[key] = Math.min(1440, base + extra);
    }
    return { enabled: settings.enabled, limits };
  }
  let status = 'disabled';
  let stop: (() => void) | undefined;
  let last: number | undefined;
  let generation = 0;
  const tabs = new Map<string, { host: string; at: number }>();
  function resetDay(t: number) {
    if (day === dayOf(t)) return;
    day = dayOf(t);
    extraMinutes = {};
    usedMs = {};
    last = undefined;
  }
  function persist() {
    store.setMeta(TOTALS, JSON.stringify({ day, usedMs, extraMinutes }));
  }
  function disable() {
    generation++;
    stop?.();
    stop = undefined;
    last = undefined;
    tabs.clear();
    status = 'disabled';
  }
  function fresh(browser: string, t: number) {
    const tab = tabs.get(browser);
    return tab && t >= tab.at && t - tab.at < 3500 ? tab : undefined;
  }
  function begin() {
    if (!settings.enabled) return;
    if (!supported) {
      status = 'unsupported';
      return;
    }
    const epoch = generation;
    status = 'unavailable';
    stop = watch(
      (exe, idle, limit, issue) => {
        if (epoch !== generation) return;
        try {
          // A full data reset removes consent even while the app stays open.
          if (!store.getMeta(PREF)) {
            disable();
            settings = off();
            extraMinutes = {};
            usedMs = {};
            return;
          }
          const t = now();
          resetDay(t);
          const dt = last === undefined ? 0 : t - last;
          last = t;
          status = 'running';
          if (!exe || !Number.isFinite(idle) || idle < 0) {
            status = issue ?? 'unidentified';
            tabs.clear();
            last = undefined;
            return;
          }
          const name = exe.toLowerCase();
          if (idle >= 300) {
            status = 'idle';
            last = undefined;
            if (limitedApp(effective(), usedMs, name)) limit();
            return;
          }
          const browser = name === 'chrome.exe' ? 'chrome' : name === 'msedge.exe' ? 'edge' : '';
          const policy = effective();
          if (dt > 0 && dt <= 2500) {
            const nearing = recordUsage(policy, usedMs, name, fresh(browser, t)?.host ?? '', dt);
            persist();
            if (nearing) {
              try {
                warn?.();
              } catch {
                /* Notification failures must not disable enforcement. */
              }
            }
          }
          if (limitedApp(policy, usedMs, name)) limit();
        } catch {
          last = undefined;
          status = 'unavailable';
        }
      },
      () => {
        if (epoch === generation) {
          status = 'unavailable';
          last = undefined;
        }
      },
    );
  }
  try {
    const data = JSON.parse(store.getMeta(TOTALS) ?? 'null');
    if (data?.day === day && data.extraMinutes && typeof data.extraMinutes === 'object')
      extraMinutes = data.extraMinutes;
    if (data?.day === day && data.usedMs && typeof data.usedMs === 'object') usedMs = data.usedMs;
    const prefs = JSON.parse(store.getMeta(PREF) ?? 'null');
    if (prefs?.enabled === true && prefs.limits && typeof prefs.limits === 'object')
      settings = prefs;
    else if (prefs?.enabled === false && prefs.limits) settings = prefs;
  } catch {
    settings = off();
  }
  begin();
  function snapshot(): UsageSnapshot {
    const t = now();
    resetDay(t);
    return {
      day,
      settings: structuredClone(settings),
      usedMs: { ...usedMs },
      extraMinutes: { ...extraMinutes },
      status,
      connectedBrowsers: [...tabs.keys()].filter((b) => fresh(b, t)),
    };
  }
  return {
    snapshot,
    configure(next) {
      resetDay(now());
      for (const key of Object.keys(extraMinutes)) {
        if (next.limits[key] !== settings.limits[key]) delete extraMinutes[key];
      }
      persist();
      store.setMeta(PREF, JSON.stringify(next));
      const changed = next.enabled !== settings.enabled;
      settings = structuredClone(next);
      if (changed || (next.enabled && status === 'unavailable')) {
        disable();
        begin();
      }
      return snapshot();
    },
    extend(key) {
      resetDay(now());
      const policy = effective();
      const current = policy.limits[key];
      if (
        !supported ||
        !settings.enabled ||
        !Object.hasOwn(settings.limits, key) ||
        !current ||
        current > 1435 ||
        !reached(policy, usedMs, key)
      )
        throw new Error('Cannot extend this budget');
      const next = { ...extraMinutes, [key]: (extraMinutes[key] ?? 0) + 5 };
      store.setMeta(TOTALS, JSON.stringify({ day, usedMs, extraMinutes: next }));
      extraMinutes = next;
      return snapshot();
    },
    clear() {
      extraMinutes = {};
      usedMs = {};
      last = undefined;
      tabs.clear();
      persist();
      return snapshot();
    },
    browser(browser, host) {
      if (!settings.enabled || !supported || !['chrome', 'edge'].includes(browser)) return [];
      const t = now();
      resetDay(t);
      tabs.set(browser, { host, at: t });
      return blockedSites(effective(), usedMs, browser);
    },
    reset() {
      extraMinutes = {};
      disable();
      settings = off();
      usedMs = {};
    },
    dispose: disable,
  };
}
