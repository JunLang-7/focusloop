import { listenForUsagePeer } from './bridge/usage-link';
import { usagePeerLifecycle } from './bridge/usage-peer';
import { randomUUID } from 'node:crypto';
import {
  crossedUsageWarning,
  openUsageLedger,
  clearPeerUsage,
  pendingUsage,
  type GroupUpdate,
  type SharedGroup,
} from '@focusloop/agent-core';
import { recordUsage, blockedSites, limitedApp, reached } from '@focusloop/agent-core';
import type { UsageSettings, UsageSnapshot } from '@focusloop/shared-types';
import { watchForeground } from './windows-usage';

export interface UsageController {
  peerOnline?(session: symbol, online: boolean): void;
  authorizePeers(grants: ReadonlyMap<string, readonly SharedGroup[]>): void;
  receiveUsage(peer: string, update: unknown): boolean;
  outgoingUsage(peer: string): GroupUpdate[];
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
interface DailyUsage {
  usedMs: Record<string, number>;
  extraMinutes: Record<string, number>;
}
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
) {
  let settings = off();
  let day = dayOf(now());
  let usedMs: Record<string, number> = {};
  let extraMinutes: Record<string, number> = {};
  let deviceId: string | undefined;
  const history = new Map<string, DailyUsage>();
  let peers: ReturnType<typeof openUsageLedger> | undefined;
  const onlineSessions = new Set<symbol>();
  let grants = new Map<string, readonly SharedGroup[]>();
  function dates(t: number) {
    const d = new Date(t);
    d.setHours(12, 0, 0, 0);
    return Array.from({ length: 7 }, () => {
      const date = dayOf(d.getTime());
      d.setDate(d.getDate() - 1);
      return date;
    });
  }
  function combined() {
    return peers?.combined(day, usedMs) ?? usedMs;
  }
  function disconnect() {
    peers = undefined;
    onlineSessions.clear();
    grants.clear();
  }
  function forget() {
    disconnect();
    deviceId = undefined;
    history.clear();
    extraMinutes = {};
    usedMs = {};
    tabs.clear();
    last = undefined;
  }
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
  const pauses = new Set<'sleep' | 'lock'>();
  const tabs = new Map<string, { host: string; at: number }>();
  function resetDay(t: number) {
    const next = dayOf(t);
    if (day === next) return;
    peers?.configure(grants, dates(t));
    // A peer can exhaust a group before this device has any local samples.
    if (Object.keys(usedMs).length || Object.keys(extraMinutes).length)
      history.set(day, { usedMs, extraMinutes });
    day = next;
    const saved = history.get(day);
    history.delete(day);
    // Keep the last six other active dates. A time-zone change may revisit one.
    while (history.size > 6) history.delete(history.keys().next().value!);
    extraMinutes = saved?.extraMinutes ?? {};
    usedMs = saved?.usedMs ?? {};
    // A panel or peer read can roll the date before the foreground callback.
    if (last === undefined || t <= last || t - last > 2500) {
      tabs.clear();
      last = undefined;
    }
  }
  function persist(extra = extraMinutes) {
    if (Object.keys(usedMs).length || history.size) deviceId ??= randomUUID();
    store.setMeta(
      TOTALS,
      JSON.stringify({
        deviceId,
        day,
        usedMs,
        extraMinutes: extra,
        history: Object.fromEntries(history),
      }),
    );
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
  function notifyWarning() {
    try {
      warn?.();
    } catch {
      /* Notification failures must not disable enforcement. */
    }
  }
  // Browser and peer callbacks can arrive before the next foreground sample after reset.
  function hasConsent() {
    if (!settings.enabled) return false;
    let erased = false;
    try {
      const raw = store.getMeta(PREF);
      erased = raw === null;
      if (raw && JSON.parse(raw)?.enabled === true) return true;
    } catch {
      // Do not transmit or enforce when consent cannot be verified.
    }
    stopSharing();
    disable();
    settings = { ...settings, enabled: false };
    if (erased) {
      settings = off();
      forget();
    } else {
      disconnect();
    }
    return false;
  }
  function begin() {
    if (pauses.size || !hasConsent()) return;
    if (!supported) {
      status = 'unsupported';
      return;
    }
    const epoch = generation;
    status = 'unavailable';
    let lastRequest: { name: string; time: number } | undefined;
    stop = watch(
      (exe, idle, limit, issue) => {
        if (epoch !== generation) return;
        try {
          if (!hasConsent()) return;
          const t = now();
          // Only split a continuous foreground sample. Clock jumps and sleep stay uncharged.
          let boundary: number | undefined;
          let carriedHost = '';
          if (
            last !== undefined &&
            t > last &&
            t - last <= 2500 &&
            dayOf(last) !== dayOf(t) &&
            exe &&
            Number.isFinite(idle) &&
            idle >= 0 &&
            idle < 300
          ) {
            const midnight = new Date(t).setHours(0, 0, 0, 0);
            if (midnight > last && midnight <= t) {
              boundary = midnight;
              const name = exe.toLowerCase();
              const browser =
                name === 'chrome.exe' ? 'chrome' : name === 'msedge.exe' ? 'edge' : '';
              carriedHost = fresh(browser, t)?.host ?? '';
              const previous = dayOf(last);
              const totals = previous === day ? usedMs : (history.get(previous)?.usedMs ?? {});
              recordUsage(effective(), totals, name, carriedHost, midnight - last);
              if (previous !== day && !history.has(previous)) {
                history.set(previous, { usedMs: totals, extraMinutes: {} });
                while (history.size > 6) history.delete(history.keys().next().value!);
              }
            }
          }
          resetDay(t);
          const dt = boundary !== undefined ? t - boundary : last === undefined ? 0 : t - last;
          if (boundary === t) persist();
          last = t;
          status = 'running';
          if (!exe || !Number.isFinite(idle) || idle < 0) {
            status = issue ?? 'unidentified';
            tabs.clear();
            last = undefined;
            return;
          }
          const name = exe.toLowerCase();
          const minimizeOnce = () => {
            if (lastRequest?.time === t && lastRequest.name === name) return;
            limit();
            lastRequest = { name, time: t };
          };
          if (idle >= 300) {
            status = 'idle';
            tabs.clear();
            last = undefined;
            if (limitedApp(effective(), combined(), name)) minimizeOnce();
            return;
          }
          const browser = name === 'chrome.exe' ? 'chrome' : name === 'msedge.exe' ? 'edge' : '';
          // Keep the extension heartbeat but invalidate site attribution on focus loss.
          // A quick return may land on a different tab before its next report arrives.
          for (const [source, tab] of tabs) {
            if (source !== browser && tab.host) tabs.set(source, { host: '', at: tab.at });
          }
          const policy = effective();
          if (dt > 0 && dt <= 2500) {
            const nearing = recordUsage(
              policy,
              usedMs,
              name,
              fresh(browser, t)?.host ?? carriedHost,
              dt,
              peers?.combined(day, {}),
            );
            persist();
            if (nearing) notifyWarning();
          }
          if (limitedApp(policy, combined(), name)) minimizeOnce();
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
    if (typeof data?.deviceId === 'string') deviceId = data.deviceId;
    const restore = (date: string, entry: Partial<DailyUsage> | null) => {
      if (
        !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
        !entry?.usedMs ||
        typeof entry.usedMs !== 'object' ||
        (!Object.keys(entry.usedMs).length && !Object.keys(entry.extraMinutes ?? {}).length)
      )
        return;
      history.set(date, { usedMs: entry.usedMs, extraMinutes: entry.extraMinutes ?? {} });
    };
    for (const [date, entry] of Object.entries<DailyUsage>(data?.history ?? {}).slice(-6))
      restore(date, entry);
    if (data?.day) restore(data.day, data);
    const today = history.get(day);
    history.delete(day);
    if (history.size > 6) history.delete(history.keys().next().value!);
    usedMs = today?.usedMs ?? {};
    extraMinutes = today?.extraMinutes ?? {};
    const prefs = JSON.parse(store.getMeta(PREF) ?? 'null');
    if (prefs?.enabled === true && prefs.limits && typeof prefs.limits === 'object')
      settings = prefs;
    else if (prefs?.enabled === false && prefs.limits) settings = prefs;
  } catch {
    settings = off();
  }
  function snapshot(): UsageSnapshot {
    const t = now();
    resetDay(t);
    return {
      day,
      hasHistory: !!deviceId || history.size > 0 || Object.keys(usedMs).length > 0,
      settings: structuredClone(settings),
      usedMs: { ...combined() },
      extraMinutes: { ...extraMinutes },
      status,
      sharing: grants.size > 0,
      peerConnected: grants.size > 0 && !pauses.size && onlineSessions.size > 0,
      connectedBrowsers: [...tabs.keys()].filter((b) => fresh(b, t)),
    };
  }
  const controller: UsageController & {
    setPaused(reason: 'sleep' | 'lock', paused: boolean): void;
  } = {
    peerOnline(session, online) {
      if (online && !pauses.size && grants.size) onlineSessions.add(session);
      else onlineSessions.delete(session);
    },
    authorizePeers(allowed) {
      disconnect();
      if (!allowed.size) {
        clearPeerUsage(store);
        return;
      }
      if (!supported || !hasConsent()) throw new Error('Enable local usage first');
      const t = now();
      resetDay(t);
      deviceId ??= randomUUID();
      persist();
      const next = new Map([...allowed].map(([id, keys]) => [id, [...keys]] as const));
      peers = openUsageLedger(store, deviceId, next, dates(t));
      grants = next;
    },
    receiveUsage(peer, update) {
      if (pauses.size || !hasConsent() || !peers || !grants.has(peer)) return false;
      resetDay(now());
      const before = peers.combined(day, {});
      if (!peers.receive(peer, update)) return false;
      const after = peers.combined(day, {});
      const { limits } = effective();
      if (
        Object.entries(after).some(([key, ms]) => {
          const local = usedMs[key] ?? 0;
          return crossedUsageWarning(limits[key] ?? 0, local + (before[key] ?? 0), local + ms);
        })
      )
        notifyWarning();
      return true;
    },
    outgoingUsage(peer) {
      const allowed = grants.get(peer);
      if (pauses.size || !hasConsent() || !allowed || !peers || peer === deviceId) return [];
      const t = now();
      resetDay(t);
      const days = new Map([...history].map(([key, value]) => [key, value.usedMs]));
      days.set(day, usedMs);
      const window = dates(t);
      return pendingUsage(days, allowed).filter((update) => window.includes(update.day));
    },
    snapshot,
    setPaused(reason, paused) {
      if (paused) {
        if (!pauses.size) {
          onlineSessions.clear();
          links.suspend();
          listener?.stop();
          listener = undefined;
          disable();
        }
        pauses.add(reason);
      } else if (pauses.delete(reason) && !pauses.size) {
        begin();
        links.resume();
        if (binding?.port)
          void listen(binding).catch(() => {
            /* Remain offline until the user retries. */
          });
      }
    },
    configure(next) {
      resetDay(now());
      for (const entry of history.values()) {
        for (const key of Object.keys(entry.extraMinutes)) {
          if (next.limits[key] !== settings.limits[key]) delete entry.extraMinutes[key];
        }
      }
      for (const key of Object.keys(extraMinutes)) {
        if (next.limits[key] !== settings.limits[key]) delete extraMinutes[key];
      }
      persist();
      store.setMeta(PREF, JSON.stringify(next));
      const changed = next.enabled !== settings.enabled;
      settings = structuredClone(next);
      if (!settings.enabled) {
        stopSharing();
        disconnect();
      }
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
        !reached(policy, combined(), key)
      )
        throw new Error('Cannot extend this budget');
      const next = { ...extraMinutes, [key]: (extraMinutes[key] ?? 0) + 5 };
      persist(next);
      extraMinutes = next;
      return snapshot();
    },
    clear() {
      stopSharing();
      clearPeerUsage(store);
      store.setMeta(TOTALS, 'null');
      forget();
      return snapshot();
    },
    browser(browser, host) {
      if (pauses.size || !hasConsent() || !supported || !['chrome', 'edge'].includes(browser))
        return [];
      const t = now();
      resetDay(t);
      tabs.set(browser, { host, at: t });
      return blockedSites(effective(), combined(), browser);
    },
    reset() {
      stopSharing();
      forget();
      disable();
      settings = off();
      usedMs = {};
    },
    dispose() {
      stopSharing();
      disconnect();
      disable();
    },
  };
  const links = usagePeerLifecycle(controller);

  type Binding = { host: string; peer: string; secret: string; port: number };
  let listening = false;
  let binding: Binding | undefined;
  let listener: ReturnType<typeof listenForUsagePeer> | undefined;
  function stopSharing() {
    listener?.stop();
    listener = undefined;
    binding = undefined;
    links.shutdown();
  }
  async function listen(config: Binding) {
    const pending = listenForUsagePeer(
      config.host,
      config.peer,
      config.secret,
      controller,
      config.port,
    );
    listening = false;
    listener = pending;
    try {
      const port = await pending.ready;
      if (listener !== pending) throw new Error('Pairing cancelled');
      listening = true;
      config.port = port;
      return port;
    } catch (error) {
      pending.stop();
      if (listener === pending) listener = undefined;
      throw error;
    }
  }
  begin();
  return {
    ...controller,
    configureLinks(approved: Parameters<typeof links.configure>[0]) {
      stopSharing();
      links.configure(approved);
    },
    async hostUsage(host: string, peer: string, secret: string, groups: readonly SharedGroup[]) {
      if (
        pauses.size ||
        !groups.length ||
        groups.some((g) => g !== 'group:douyin' && g !== 'group:browsers')
      )
        throw new Error('Missing active consent');
      stopSharing();
      controller.authorizePeers(new Map([[peer, groups]]));
      const config = { host, peer, secret, port: 0 };
      binding = config;
      try {
        return await listen(config);
      } catch (error) {
        if (binding === config) {
          stopSharing();
          controller.authorizePeers(new Map());
        }
        throw error;
      }
    },
    isHostingUsage: () => !!listener && listening,
  };
}
