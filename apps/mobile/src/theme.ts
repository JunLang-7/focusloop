export const THEME_OPTIONS = [
  { value: 'system', label: '跟随系统' },
  { value: 'light', label: '日间模式' },
  { value: 'dark', label: '夜间模式' },
] as const;

export type ThemePreference = (typeof THEME_OPTIONS)[number]['value'];

export function readTheme(raw: string | null): ThemePreference {
  return raw === 'light' || raw === 'dark' ? raw : 'system';
}

export function resolveTheme(
  preference: ThemePreference,
  system: 'light' | 'dark' | null | undefined,
) {
  return preference === 'system' ? (system === 'dark' ? 'dark' : 'light') : preference;
}

export const palettes = {
  light: {
    page: '#f5f7fc',
    surface: '#ffffff',
    text: '#182338',
    muted: '#465671',
    accent: '#214e91',
    border: '#d5deed',
    progress: '#336bd4',
    option: '#e8eef8',
    selected: '#d9e8ff',
    selectedText: '#174b92',
    button: '#2459b1',
    onButton: '#ffffff',
    warning: '#89440d',
    warningFill: '#a85710',
    scrim: '#0e182a80',
  },
  dark: {
    page: '#10141c',
    surface: '#161d2a',
    text: '#f1f5fc',
    muted: '#a6b2c6',
    accent: '#99c2ff',
    border: '#2a3242',
    progress: '#85b0ff',
    option: '#1e2532',
    selected: '#2a4266',
    selectedText: '#bcdbff',
    button: '#91bbff',
    onButton: '#0c1a33',
    warning: '#ffca7a',
    warningFill: '#ffca7a',
    scrim: '#050810b3',
  },
};

export type ThemeColors = (typeof palettes)['light'];
