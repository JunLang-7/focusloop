import { describe, expect, it } from 'vitest';
import {
  IPC_CHANNELS,
  AGENT_MEMORY_SCOPES,
  CLOCK_FORMATS,
  INSIGHT_RANGES,
  PRESENCE_MODES,
  SUPPORTED_LOCALES,
  THEME_PREFERENCES,
  TUTOR_MODES,
} from '@focusloop/shared-types';
import { payload } from './payloads';
import {
  parseConfirmProposal,
  parseCourseId,
  parseDeleteAllData,
  parseDispatchRequest,
  parseEndSession,
  parseExecuteProposal,
  parseImportMaterial,
  parseInsightsRequest,
  parseMemoryList,
  parseNoArgs,
  parsePreferenceDelete,
  parseProposeStructuralChange,
  parseResolveIntervention,
  parseResumeDecision,
  parseSessionId,
  parseListMoods,
  parseSaveMood,
  parseSetLocale,
  parseSetAmbientSound,
  parseSetOnboarded,
  parseSetPresenceMode,
  parseUsageSettings,
  parseSetReminderEnabled,
  parseSetReminderTime,
  parseSetClockFormat,
  parseSetTheme,
  parseSimulatorCommand,
  parseStartSession,
  parseTutorAsk,
} from './validate';

/**
 * Regression guard for the bug that shipped in the first packaged build:
 * the preload sent a bare string to the session-scoped channels while the main
 * process validated an object, so every refresh raised
 * "focusloop:resume:get: expected an object payload".
 *
 * The test drives each channel with the *exact* payload builder the preload
 * uses, so the two sides of the bridge cannot drift apart again.
 */
describe('the preload and the main process agree on every payload', () => {
  it('no-argument channels accept what the preload sends', () => {
    const channels = [
      IPC_CHANNELS.getAppVersion,
      IPC_CHANNELS.getRuntimeInfo,
      IPC_CHANNELS.listCourses,
      IPC_CHANNELS.getCurrentSession,
      IPC_CHANNELS.previewShrink,
      IPC_CHANNELS.getDashboard,
      IPC_CHANNELS.getSimulatorAvailability,
      IPC_CHANNELS.getBridgeInfo,
      IPC_CHANNELS.getSettings,
      // Added with AG1 and initially left off this list — which made the one channel that was new the
      // one channel the test did not drive, in the file whose stated premise is *every* payload.
      IPC_CHANNELS.getDataInfo,
      IPC_CHANNELS.openDataFolder,
      IPC_CHANNELS.memoryCleanup,
    ];
    for (const channel of channels) {
      expect(() => parseNoArgs(channel, payload.none())).not.toThrow();
    }
  });

  it('course-scoped channels accept what the preload sends', () => {
    expect(parseCourseId(IPC_CHANNELS.getCourse, payload.courseId('course-1'))).toBe('course-1');
    expect(parseStartSession(IPC_CHANNELS.startSession, payload.startSession('course-1'))).toEqual({
      courseId: 'course-1',
    });
  });

  it('session-scoped channels accept what the preload sends', () => {
    const channels = [
      IPC_CHANNELS.getSessionProgress,
      IPC_CHANNELS.listEvents,
      IPC_CHANNELS.getCheckpoint,
      IPC_CHANNELS.createCheckpoint,
      IPC_CHANNELS.getResumeCard,
      IPC_CHANNELS.listOutcomes,
      IPC_CHANNELS.memorySummary,
      IPC_CHANNELS.memoryClear,
      IPC_CHANNELS.preferencesList,
    ];
    for (const channel of channels) {
      expect(parseSessionId(channel, payload.sessionId('session-1'))).toBe('session-1');
    }
  });

  it('the preference-delete channel accepts what the preload sends', () => {
    expect(
      parsePreferenceDelete(
        IPC_CHANNELS.preferenceDelete,
        payload.preferenceDelete('p-1', 'session-1'),
      ),
    ).toEqual({ id: 'p-1', sessionId: 'session-1' });
  });

  it('the memory-list channel accepts what the preload sends, for every scope and window', () => {
    for (const scope of AGENT_MEMORY_SCOPES) {
      expect(
        parseMemoryList(IPC_CHANNELS.memoryList, payload.memoryList('session-1', scope)),
      ).toEqual({ sessionId: 'session-1', scope, window: {} });
      // A bounded read (AG7.3) crosses the boundary only as a well-formed window.
      expect(
        parseMemoryList(
          IPC_CHANNELS.memoryList,
          payload.memoryList('session-1', scope, {
            since: '2026-01-01T00:00:00.000Z',
            until: '2026-02-01T00:00:00.000Z',
            limit: 50,
          }),
        ),
      ).toEqual({
        sessionId: 'session-1',
        scope,
        window: {
          since: '2026-01-01T00:00:00.000Z',
          until: '2026-02-01T00:00:00.000Z',
          limit: 50,
        },
      });
    }
  });

  it('resume decisions accept what the preload sends', () => {
    const request = payload.resumeDecision('cp-1');
    expect(parseResumeDecision(IPC_CHANNELS.acceptResume, request)).toEqual({
      checkpointId: 'cp-1',
    });
    expect(parseResumeDecision(IPC_CHANNELS.dismissResume, request)).toEqual({
      checkpointId: 'cp-1',
    });
  });

  it('the locale channel accepts what the preload sends', () => {
    for (const locale of SUPPORTED_LOCALES) {
      expect(parseSetLocale(IPC_CHANNELS.setLocale, payload.setLocale(locale))).toEqual({ locale });
    }
  });

  it('the theme channel accepts what the preload sends', () => {
    for (const theme of THEME_PREFERENCES) {
      expect(parseSetTheme(IPC_CHANNELS.setTheme, payload.setTheme(theme))).toEqual({ theme });
    }
  });

  it('the ambient channel accepts what the preload sends', () => {
    for (const ambientSound of [true, false]) {
      expect(
        parseSetAmbientSound(IPC_CHANNELS.setAmbientSound, payload.setAmbientSound(ambientSound)),
      ).toEqual({ ambientSound });
    }
  });

  it('the reminder channels accept what the preload sends, and refuse an unreadable time', () => {
    expect(
      parseSetReminderEnabled(IPC_CHANNELS.setReminderEnabled, payload.setReminderEnabled(true)),
    ).toEqual({ reminderEnabled: true });
    expect(
      parseSetReminderTime(IPC_CHANNELS.setReminderTime, payload.setReminderTime('18:30')),
    ).toEqual({ reminderTime: '18:30' });
    expect(parseSetOnboarded(IPC_CHANNELS.setOnboarded, payload.setOnboarded(true))).toEqual({
      onboarded: true,
    });
    expect(() =>
      parseSetReminderTime(IPC_CHANNELS.setReminderTime, { reminderTime: '25:00' }),
    ).toThrowError(/HH:MM/);
  });

  it('the clock channel accepts what the preload sends, and refuses anything else', () => {
    for (const clockFormat of CLOCK_FORMATS) {
      expect(
        parseSetClockFormat(IPC_CHANNELS.setClockFormat, payload.setClockFormat(clockFormat)),
      ).toEqual({ clockFormat });
    }
    expect(() =>
      parseSetClockFormat(IPC_CHANNELS.setClockFormat, { clockFormat: '13h' }),
    ).toThrowError(/unsupported clock format/);
  });

  it('checks daily limits before configuring usage', () => {
    const parse = (limits: unknown) =>
      parseUsageSettings(IPC_CHANNELS.setUsage, { enabled: true, limits });
    const limits = {
      'app:test.exe': 1,
      'site:example.com': 1440,
      'group:browsers': 30,
      'group:douyin': 5,
    };
    expect(parse(limits)).toEqual({ enabled: true, limits });
    for (const minutes of [0, 1441, 1.5, '1', NaN]) {
      expect(() => parse({ 'group:browsers': minutes })).toThrow();
    }
    for (const key of ['app:TEST.exe', 'group:other', 'site:example.com/path']) {
      expect(() => parse({ [key]: 1 })).toThrow();
    }
  });

  it('the presence channel accepts what the preload sends, and refuses a mode nobody implemented', () => {
    const channel = IPC_CHANNELS.setPresenceMode;
    for (const shortcut of ['', 'CommandOrControl+Shift+F', 'CommandOrControl+Shift+Y']) {
      const request = payload.setPresenceMode('window', shortcut, false);
      expect(parseSetPresenceMode(channel, request)).toEqual({
        presenceMode: 'window',
        presenceShortcut: shortcut,
        presenceMuted: false,
      });
    }
    for (const invalid of [{ presenceShortcut: 'Ctrl+A' }, { presenceMuted: 'false' }]) {
      expect(() => parseSetPresenceMode(channel, { presenceMode: 'tray', ...invalid })).toThrow();
    }
    for (const presenceMode of PRESENCE_MODES) {
      expect(
        parseSetPresenceMode(IPC_CHANNELS.setPresenceMode, payload.setPresenceMode(presenceMode)),
      ).toEqual({ presenceMode });
    }
    expect(() =>
      parseSetPresenceMode(IPC_CHANNELS.setPresenceMode, { presenceMode: 'menu-bar' }),
    ).toThrowError(/unsupported presence mode/);
  });

  it('the mood channels accept what the preload sends, and refuse a value the screen cannot offer', () => {
    expect(parseSaveMood(IPC_CHANNELS.saveMood, payload.saveMood(4, 'fine'))).toEqual({
      mood: 4,
      note: 'fine',
    });
    expect(parseListMoods(IPC_CHANNELS.listMoods, payload.listMoods(14))).toEqual({ limit: 14 });
    expect(() => parseSaveMood(IPC_CHANNELS.saveMood, { mood: 6, note: '' })).toThrowError(
      /between 1 and 5/,
    );
    expect(() => parseListMoods(IPC_CHANNELS.listMoods, { limit: 10_000 })).toThrowError(
      /between 0 and 366/,
    );
  });

  it('the insights channel accepts what the preload sends', () => {
    for (const range of INSIGHT_RANGES) {
      expect(parseInsightsRequest(IPC_CHANNELS.getInsights, payload.insights(range))).toEqual({
        range,
      });
    }
  });

  it('the tutor channel accepts what the preload sends, for every mode and an empty question', () => {
    for (const mode of TUTOR_MODES) {
      expect(
        parseTutorAsk(
          IPC_CHANNELS.askTutor,
          payload.askTutor({ sessionId: 'session-1', mode, question: 'why?' }),
        ),
      ).toEqual({ sessionId: 'session-1', mode, question: 'why?' });
    }

    // Empty is a payload the renderer really sends — an Ask button pressed on an empty box — and it has
    // to survive the boundary, because the outcome for it is the domain's to produce.
    expect(
      parseTutorAsk(
        IPC_CHANNELS.askTutor,
        payload.askTutor({ sessionId: 'session-1', mode: 'HINT', question: '' }),
      ),
    ).toEqual({ sessionId: 'session-1', mode: 'HINT', question: '' });
  });

  it('a bare string is rejected — the regression that caused the error banner', () => {
    const channels = [
      IPC_CHANNELS.getSessionProgress,
      IPC_CHANNELS.listEvents,
      IPC_CHANNELS.getCheckpoint,
      IPC_CHANNELS.createCheckpoint,
      IPC_CHANNELS.getResumeCard,
      IPC_CHANNELS.listOutcomes,
      IPC_CHANNELS.getCourse,
    ];
    for (const channel of channels) {
      expect(() => {
        if (channel === IPC_CHANNELS.getCourse) parseCourseId(channel, 'course-1');
        else parseSessionId(channel, 'session-1');
      }).toThrowError(/expected an object payload/);
    }
  });

  it('every remaining channel accepts what the preload sends', () => {
    expect(
      parseImportMaterial(
        IPC_CHANNELS.importMaterial,
        payload.importMaterial('notes.md', '# Title'),
      ),
    ).toEqual({ fileName: 'notes.md', content: '# Title' });

    expect(
      parseEndSession(IPC_CHANNELS.endSession, payload.endSession('session-1', 'user')),
    ).toEqual({ sessionId: 'session-1', reason: 'user' });

    /*
     * The deletion's confirmation is the one payload that is a decision rather than data, and it is asserted
     * from the builder for the same reason as the rest: the renderer's press and the main process's rule have
     * to be talking about the same field.
     */
    expect(
      parseDeleteAllData(
        IPC_CHANNELS.deleteAllData,
        payload.confirmDeleteAllData({
          confirmed: true,
        }),
      ),
    ).toEqual({ confirmed: true });

    const dispatch = payload.dispatchEvent({
      sessionId: 'session-1',
      type: 'TASK_STARTED',
      source: 'user',
      payload: { taskId: 't1' },
    });
    expect(parseDispatchRequest(IPC_CHANNELS.dispatchEvent, dispatch).type).toBe('TASK_STARTED');

    expect(
      parseSimulatorCommand(
        IPC_CHANNELS.simulateEvent,
        payload.simulatorCommand('distraction', 'session-1'),
      ),
    ).toEqual({ command: 'distraction', sessionId: 'session-1' });

    expect(
      parseResolveIntervention(
        IPC_CHANNELS.resolveIntervention,
        payload.resolveIntervention({
          interventionId: 'i1',
          accepted: true,
          dismissed: false,
          taskCompleted: false,
        }),
      ),
    ).toMatchObject({ interventionId: 'i1', accepted: true });

    expect(
      parseProposeStructuralChange(
        IPC_CHANNELS.proposeStructuralChange,
        payload.proposeStructuralChange({
          sessionId: 'session-1',
          kind: 'structural-write',
          payload: { op: 'demo' },
          createdBy: 'test-tool',
          idempotencyKey: 'k1',
        }),
      ),
    ).toMatchObject({ sessionId: 'session-1', kind: 'structural-write' });

    expect(
      parseConfirmProposal(
        IPC_CHANNELS.confirmProposal,
        payload.confirmProposal({
          proposalId: 'p1',
          sessionId: 'session-1',
          expectedHash: 'abc',
        }),
      ),
    ).toEqual({ proposalId: 'p1', sessionId: 'session-1', expectedHash: 'abc' });

    expect(
      parseExecuteProposal(
        IPC_CHANNELS.executeProposal,
        payload.executeProposal({
          proposalId: 'p1',
          sessionId: 'session-1',
          idempotencyKey: 'k1',
        }),
      ),
    ).toEqual({ proposalId: 'p1', sessionId: 'session-1', idempotencyKey: 'k1' });
  });

  it('hostile proposal payloads are refused at the boundary', () => {
    expect(() =>
      parseProposeStructuralChange(IPC_CHANNELS.proposeStructuralChange, {
        sessionId: 's',
        kind: 'shrink-task',
        payload: {},
        createdBy: 'x',
        idempotencyKey: 'k',
      }),
    ).toThrowError(/unknown proposal kind/);

    expect(() =>
      parseConfirmProposal(IPC_CHANNELS.confirmProposal, {
        proposalId: 'p',
        sessionId: 's',
        // missing expectedHash
      }),
    ).toThrowError(/expectedHash/);

    expect(() =>
      parseProposeStructuralChange(IPC_CHANNELS.proposeStructuralChange, {
        sessionId: 's',
        kind: 'structural-write',
        payload: 'not-an-object',
        createdBy: 'x',
        idempotencyKey: 'k',
      }),
    ).toThrowError(/payload/);
  });
});
