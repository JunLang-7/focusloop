import { usagePermissions } from './usage';

interface StoredSettings {
  usage?: boolean;
  port?: number;
  token?: string;
  enabled?: boolean;
}

const SETTINGS_KEY = 'focusloop-bridge-settings';

function element<T extends HTMLElement>(id: string): T {
  const found = document.getElementById(id);
  if (found === null) throw new Error(`Missing element #${id}`);
  return found as T;
}

const zh = /^zh(?:-|$)/i.test(chrome.i18n.getUILanguage());
if (zh) {
  document.documentElement.lang = 'zh-Hans';
  const labels = {
    intro: '连接本机的 FocusLoop 桌面端。',
    portLabel: '端口',
    tokenLabel: '会话令牌（在电脑端查看）',
    usageLabel: '启用每日限额',
    notice:
      '允许扩展查看标签页网址并限制网站。每秒只向本机发送当前前台网站的域名。达到网站限额时，提示页会替换当前网页，请提前保存。',
    save: '保存并连接',
    status: '正在连接…',
    privacy: '不读取网页内容、表单输入或 Cookie。',
  };
  for (const [id, text] of Object.entries(labels)) element(id).textContent = text;
}

async function loadSettings(): Promise<StoredSettings> {
  const stored = await chrome.storage.local.get(SETTINGS_KEY);
  return (stored[SETTINGS_KEY] as StoredSettings | undefined) ?? {};
}

async function refresh(): Promise<void> {
  const settings = await loadSettings();
  element<HTMLInputElement>('port').value = String(settings.port ?? 47615);
  element<HTMLInputElement>('token').value = settings.token ?? '';
  element<HTMLInputElement>('usage').checked =
    settings.usage === true && (await chrome.permissions.contains(usagePermissions));

  const response = (await chrome.runtime.sendMessage({ type: 'status' })) as
    | {
        status?: {
          connected: boolean;
          queued: number;
          lastError: string | null;
          lastState: string | null;
        };
      }
    | undefined;

  const status = response?.status;
  element('status').textContent = zh
    ? [
        status?.connected ? '已连接' : '未连接',
        '待发送 ' + (status?.queued ?? 0),
        '当前状态 ' + (status?.lastState ?? '—'),
        '最近错误 ' + (status?.lastError ?? '无'),
      ].join('\n')
    : [
        `connected: ${status?.connected === true ? 'yes' : 'no'}`,
        `queued: ${status?.queued ?? 0}`,
        `state: ${status?.lastState ?? '—'}`,
        `last error: ${status?.lastError ?? 'none'}`,
      ].join('\n');
}

async function save(): Promise<void> {
  const port = Number(element<HTMLInputElement>('port').value);
  const token = element<HTMLInputElement>('token').value.trim();
  const requested = element<HTMLInputElement>('usage').checked;
  const validPort = Number.isInteger(port) && port >= 1024 && port <= 65535;
  if (requested && !validPort) {
    element('feedback').textContent = zh
      ? '请输入 1024 到 65535 之间的整数端口。'
      : 'Enter a whole port number from 1024 to 65535.';
    return;
  }
  const usage =
    requested && token.length >= 16 && (await chrome.permissions.request(usagePermissions));
  await chrome.storage.local.set({
    [SETTINGS_KEY]: {
      port: validPort ? port : ((await loadSettings()).port ?? 47615),
      token,
      usage,
      enabled: token.length >= 16,
    } satisfies StoredSettings,
  });
  if (!usage) {
    const cleared = await chrome.runtime.sendMessage({ type: 'usage-stop' }).catch(() => false);
    await chrome.permissions.remove(usagePermissions);
    if (cleared !== true) {
      element('feedback').textContent = zh
        ? '无法确认限额已解除。请重新保存或重启浏览器。'
        : 'Could not confirm rule removal. Save again or restart the browser to clear session limits.';
      return;
    }
  }
  element('feedback').textContent =
    requested && !usage
      ? zh
        ? '限额未开启。请检查会话令牌并允许访问标签页。'
        : 'Limits off. Check the session token and allow tab access.'
      : zh
        ? '设置已保存。'
        : 'Settings saved.';
  window.setTimeout(() => void refresh(), 350);
}

element<HTMLButtonElement>('save').addEventListener(
  'click',
  () =>
    void save().catch(() => {
      element('feedback').textContent = zh
        ? '保存失败，请检查扩展权限。'
        : 'Could not update settings. Check extension permissions.';
      void refresh();
    }),
);
void refresh();
