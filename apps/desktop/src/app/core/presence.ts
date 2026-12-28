export const shortcuts = ['CommandOrControl+Shift+F', 'CommandOrControl+Shift+Y'];

export function shortcutLabel(platform: string, shortcut: string): string {
  if (!shortcuts.includes(shortcut)) return '';
  return shortcut.replace('CommandOrControl+Shift+', platform === 'darwin' ? '⌘⇧' : 'Ctrl+Shift+');
}

export function shortcutStatus(mode: string, shortcut: string, registered: boolean) {
  if (mode !== 'tray' || !shortcuts.includes(shortcut)) return 'settings.shortcutDisabled';
  return registered ? 'more.presence.shortcutOn' : 'more.presence.shortcutOff';
}
