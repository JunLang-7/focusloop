import { describe, expect, it } from 'vitest';
import { DEFAULT_LOCALE } from './settings';
import { emptyPresenceLog, presenceRecordKey, resumeNoticeCopy, trayCopy } from './presence';

describe('resumeNoticeCopy', () => {
  it('has a title and a body for every supported locale', () => {
    for (const locale of ['en', 'zh'] as const) {
      expect(resumeNoticeCopy(locale).title.length).toBeGreaterThan(0);
      expect(resumeNoticeCopy(locale).body.length).toBeGreaterThan(0);
    }
  });

  it('falls back to the default for a locale nobody wrote wording for', () => {
    expect(resumeNoticeCopy('fr' as never)).toEqual(resumeNoticeCopy(DEFAULT_LOCALE));
  });
});

describe('trayCopy', () => {
  it('has every label for every supported locale', () => {
    for (const locale of ['en', 'zh'] as const) {
      const copy = trayCopy(locale);
      expect(copy.show.length).toBeGreaterThan(0);
      expect(copy.quit.length).toBeGreaterThan(0);
      expect(copy.tooltip.length).toBeGreaterThan(0);
    }
  });

  it('falls back to the default for a locale nobody wrote wording for', () => {
    expect(trayCopy('fr' as never)).toEqual(trayCopy(DEFAULT_LOCALE));
  });
});

describe('presenceRecordKey', () => {
  it('scopes the key so it can never collide with a settings key', () => {
    expect(presenceRecordKey('abc')).toBe('presence:abc');
  });
});

describe('emptyPresenceLog', () => {
  it('is the log a caller with no presence machinery reads', () => {
    expect(emptyPresenceLog()).toEqual({
      sessions: [],
      shown: 0,
      clicked: 0,
      shortcutRegistered: false,
    });
  });
});
