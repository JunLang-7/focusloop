import { expect, it } from 'vitest';
import { shortcutStatus, shortcutLabel, shortcuts } from './presence';

it('only reports conflicts for requested global shortcuts in tray mode', () => {
  expect(shortcutStatus('tray', '', false)).toBe('settings.shortcutDisabled');
  for (const key of shortcuts) {
    expect(shortcutStatus('window', key, false)).toBe('settings.shortcutDisabled');
    expect(shortcutStatus('tray', key, false)).toBe('more.presence.shortcutOff');
    expect(shortcutStatus('tray', key, true)).toBe('more.presence.shortcutOn');
  }
});

it('labels the selected key and leaves disabled shortcuts blank', () => {
  expect(shortcutLabel('win32', '')).toBe('');
  expect(shortcutLabel('linux', 'CommandOrControl+Shift+Y')).toBe('Ctrl+Shift+Y');
  expect(shortcutLabel('darwin', 'CommandOrControl+Shift+F')).toBe('⌘⇧F');
});
