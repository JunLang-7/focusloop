import { expect, it } from 'vitest';
import { readTheme, resolveTheme } from './theme';

it('uses the system preference for new installs and invalid saved values', () => {
  expect(readTheme(null)).toBe('system');
  expect(readTheme('system')).toBe('system');
  expect(readTheme('invalid')).toBe('system');
  expect(resolveTheme('system', 'dark')).toBe('dark');
  expect(resolveTheme('system', 'light')).toBe('light');
  expect(resolveTheme('system', null)).toBe('light');
});

it('restores a manual choice independently of the system setting', () => {
  expect(resolveTheme(readTheme('light'), 'dark')).toBe('light');
  expect(resolveTheme(readTheme('dark'), 'light')).toBe('dark');
});
