import { afterEach, expect, it, vi } from 'vitest';
afterEach(() => vi.unstubAllGlobals());
it.each(['zh-CN', 'zh-TW', 'en-US'])(
  'uses browser language %s for the limit notice',
  async (locale) => {
    vi.resetModules();
    const heading = { textContent: 'Daily limit reached' };
    const lines = [{ textContent: '' }, { textContent: '' }];
    vi.stubGlobal('chrome', { i18n: { getUILanguage: () => locale } });
    vi.stubGlobal('document', {
      documentElement: { lang: 'en' },
      querySelector: () => heading,
      querySelectorAll: () => lines,
    });
    await import('./blocked');
    if (locale.startsWith('zh')) {
      expect(document.documentElement.lang).toBe('zh-Hans');
      expect(heading.textContent).toBe('今日已达限额');
      expect(lines[1]?.textContent).toContain('仅今天加 5 分钟');
    } else expect(heading.textContent).toBe('Daily limit reached');
  },
);
