import { BRIDGE_DEFAULT_PORT } from '@focusloop/shared-types';

export const usagePermissions: chrome.permissions.Permissions = { permissions: ['tabs'] };
const ruleId = 10001;
const leaseMs = 5000;

function hostname(url?: string): string {
  if (!url) return '';
  try {
    const parsed = new URL(url);
    return /^https?:$/.test(parsed.protocol) ? parsed.hostname.replace(/\.$/, '') : '';
  } catch {
    return '';
  }
}

export function usageRules(domains: string[]): chrome.declarativeNetRequest.Rule[] {
  if (!domains.length) return [];
  const dnr = chrome.declarativeNetRequest;
  return [
    {
      id: ruleId,
      action: { type: dnr.RuleActionType.BLOCK },
      condition: {
        regexFilter: '^https?://',
        resourceTypes: [dnr.ResourceType.MAIN_FRAME],
        ...(domains.includes('*') ? {} : { requestDomains: domains }),
      },
    },
  ];
}

export function startUsage(): void {
  let generation = 0;
  let socket: WebSocket | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let policy: string[] = [];
  let writes = Promise.resolve(true);

  // Serialize replacements so a late install cannot outlive a disconnect.
  function replace(domains: string[]) {
    policy = domains;
    writes = writes
      .then(async () => {
        if (!chrome.declarativeNetRequest) return false;
        const update = () =>
          chrome.declarativeNetRequest.updateSessionRules({
            removeRuleIds: [ruleId],
            addRules: usageRules(domains),
          });
        // Session rules survive a bridge disconnect. Retry transient removal
        // failures within this write so cleanup cannot erase a newer policy.
        for (const delay of [0, 100, 300]) {
          if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
          try {
            await update();
            return true;
          } catch (error) {
            if (domains.length || delay === 300) throw error;
          }
        }
        return false;
      })
      .catch(() => false)
      .then((ok) => {
        if (!ok && policy === domains && domains.length) void replace([]);
        return ok;
      });
    return writes;
  }

  let sampleId = 0;
  async function tick(ws: WebSocket, token: string) {
    const sample = ++sampleId;
    const win = await chrome.windows.getLastFocused();
    if (socket !== ws || sample !== sampleId) return;
    const domains = policy;
    const [active] =
      win.focused && !win.incognito && win.state !== 'minimized'
        ? await chrome.tabs.query({ active: true, lastFocusedWindow: true })
        : [];
    if (
      socket !== ws ||
      sample !== sampleId ||
      ws.readyState !== WebSocket.OPEN ||
      Date.now() >= deadline
    )
      return;
    const host =
      active?.active &&
      !active.incognito &&
      !active.discarded &&
      !active.frozen &&
      !active.pendingUrl &&
      active.windowId === win.id &&
      win.id !== undefined
        ? hostname(active.url)
        : '';
    const browser = /Edg\//.test(navigator.userAgent) ? 'edge' : 'chrome';
    ws.send(JSON.stringify({ token, type: 'USAGE', browser, host }));
    if (
      !host ||
      !active?.active ||
      active.id === undefined ||
      active.pendingUrl ||
      domains !== policy ||
      domains.includes('*') ||
      Date.now() >= deadline ||
      !domains.some((d) => host === d || host.endsWith('.' + d))
    )
      return;
    // Never redirect a replacement page based on an earlier tab snapshot.
    const current = await chrome.tabs.get(active.id).catch(() => undefined);
    if (
      !current?.active ||
      current.windowId !== win.id ||
      current.incognito ||
      current.discarded ||
      current.frozen ||
      current.pendingUrl ||
      hostname(current.url) !== host ||
      socket !== ws ||
      ws.readyState !== WebSocket.OPEN ||
      sample !== sampleId ||
      domains !== policy ||
      Date.now() >= deadline
    )
      return;
    await chrome.tabs
      .update(active.id, { url: chrome.runtime.getURL('blocked.html') })
      .catch(() => {});
  }

  function stop() {
    generation++;
    clearInterval(timer);
    clearTimeout(retry);
    const old = socket;
    socket = undefined;
    old?.close();
    return replace([]);
  }

  let deadline = 0;
  async function restart() {
    const clearing = stop();
    const current = generation;
    await clearing;
    const key = 'focusloop-bridge-settings';
    const settings = (await chrome.storage.local.get(key))[key] as
      { usage?: boolean; enabled?: boolean; token?: string; port?: number } | undefined;
    if (
      settings?.usage !== true ||
      settings.enabled === false ||
      typeof settings.token !== 'string' ||
      settings.token.length < 16 ||
      !(await chrome.permissions.contains(usagePermissions)) ||
      current !== generation
    )
      return;
    const token = settings.token;
    const port = settings.port ?? BRIDGE_DEFAULT_PORT;
    if (!Number.isInteger(port) || port < 1 || port > 65535) return;
    const ws = new WebSocket(`ws://127.0.0.1:${port}/usage`);
    socket = ws;
    deadline = Date.now() + leaseMs;
    function disconnect() {
      if (socket !== ws) return;
      void stop();
      retry = setTimeout(() => void restart(), 3000);
    }
    function poll() {
      if (Date.now() >= deadline) return disconnect();
      if (ws.readyState === WebSocket.OPEN) void tick(ws, token).catch(disconnect);
    }
    ws.onopen = poll;
    ws.onerror = ws.onclose = disconnect;
    ws.onmessage = (event) => {
      if (socket !== ws) return;
      if (Date.now() >= deadline) return disconnect();
      try {
        const data = JSON.parse(event.data);
        if (
          data?.type !== 'USAGE_POLICY' ||
          !Array.isArray(data.blocked) ||
          !data.blocked.every(
            (d: unknown) =>
              typeof d === 'string' && (d === '*' || /^[a-z0-9_-]+(?:\.[a-z0-9_-]+)*$/i.test(d)),
          )
        )
          return disconnect();
        deadline = Date.now() + leaseMs;
        const next = data.blocked.map((d: string) => d.toLowerCase());
        if (next.join(',') !== policy.join(',')) void replace(next);
      } catch {
        disconnect();
      }
    };
    timer = setInterval(poll, 1000);
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes['focusloop-bridge-settings']) void restart();
  });
  chrome.permissions.onRemoved.addListener(() => void restart());
  chrome.runtime.onMessage.addListener((message, _sender, respond) => {
    if (message?.type !== 'usage-stop') return false;
    void stop().then((cleared) => respond(cleared));
    return true;
  });
  chrome.alarms.onAlarm.addListener(() => {
    if (!socket && !retry) void restart();
  });
  void restart();
}
