import { describe, expect, it } from 'vitest';
import {
  PRESENCE_SHORTCUT,
  presenceShortcutKeys,
  presenceShortcutLabel,
  trayCopy,
} from '@focusloop/shared-types';

describe('presenceShortcutKeys', () => {
  it('writes the Mac shortcut the way a Mac keyboard shows it', () => {
    expect(presenceShortcutKeys('darwin')).toEqual(['⌘', '⇧', 'F']);
    expect(presenceShortcutLabel('darwin')).toBe('⌘⇧F');
  });

  it('spells out the modifiers everywhere else, because Ctrl has no glyph', () => {
    expect(presenceShortcutKeys('win32')).toEqual(['Ctrl', '+', 'Shift', '+', 'F']);
    expect(presenceShortcutLabel('win32')).toBe('Ctrl+Shift+F');
    expect(presenceShortcutLabel('linux')).toBe('Ctrl+Shift+F');
  });

  it('is Electron vocabulary, so the hint and the registration cannot disagree', () => {
    expect(PRESENCE_SHORTCUT).toBe('CommandOrControl+Shift+F');
  });
});

describe('trayCopy', () => {
  it('names every one of the eight states in both languages', () => {
    const states = [
      'READY',
      'INITIATION_FRICTION',
      'FOCUSED',
      'CONFUSED',
      'OVERLOADED',
      'DISTRACTED',
      'INTERRUPTED',
      'RESUMING',
    ] as const;
    for (const locale of ['en', 'zh'] as const) {
      const copy = trayCopy(locale);
      for (const state of states) {
        expect(copy.states[state].length).toBeGreaterThan(0);
      }
      // The toast's one button is a sentence a learner reads, not a verb the app shouts.
      expect(copy.open.length).toBeGreaterThan(0);
    }
  });
});
