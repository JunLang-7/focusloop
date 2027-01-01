import { readFileSync } from 'node:fs';
import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => vi.unstubAllGlobals());
it.each(['zh-CN', 'en-US'])(
  'renders popup controls for %s without asking for tab access',
  async (locale) => {
    vi.resetModules();
    const html = readFileSync(new URL('./popup.html', import.meta.url), 'utf8');
    const nodes = new Map(
      Array.from(html.matchAll(/id="([^"]+)"/g), (m) => [
        m[1],
        { textContent: '', addEventListener: vi.fn() },
      ]),
    );
    const request = vi.fn();
    vi.stubGlobal('chrome', {
      i18n: { getUILanguage: () => locale },
      storage: { local: { get: async () => ({}) } },
      runtime: { sendMessage: async () => ({}) },
      permissions: { request },
    });
    vi.stubGlobal('document', {
      documentElement: { lang: 'en' },
      getElementById: (id: string) => nodes.get(id),
    });
    await import('./popup');
    await vi.waitFor(() =>
      expect(nodes.get('status')?.textContent).toContain(
        locale === 'zh-CN' ? '未连接' : 'connected: no',
      ),
    );
    if (locale === 'zh-CN') expect(nodes.get('notice')?.textContent).toContain('请提前保存');
    expect(request).not.toHaveBeenCalled();
    expect(html).toContain('type="password"');
  },
);
