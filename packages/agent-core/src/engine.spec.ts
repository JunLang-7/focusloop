import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ProviderError, createProviderSelection } from '@focusloop/llm-provider';
import {
  DEFAULT_RESUME_POLICY_CONFIG,
  LEARNER_ANSWER_CHARACTERS,
  TUTOR_LIMITS,
  coerceClockFormat,
  coercePresenceMode,
  type AIProvider,
  type CompletionRequest,
  type Course,
  type LearningEvent,
  type RescueOutcomeSummary,
} from '@focusloop/shared-types';
import { EngineError, FocusLoopEngine } from './engine';
import { DEMO_COURSE_ID } from './demo-course';
import { DEFAULT_DEMO_COPY, DEFAULT_TASK_COPY, type CourseCopy } from './course-copy';
import { createTestEngine, type TestEngine } from './test-helpers';

function failingProvider(): AIProvider & { readonly requests: CompletionRequest[] } {
  const requests: CompletionRequest[] = [];
  return Object.assign(
    {
      id: 'deepseek',
      model: 'deepseek-chat',
      offline: false,
      complete: async (request: CompletionRequest) => {
        requests.push(request);
        throw new ProviderError('offline', 'deepseek', 'no network in this test');
      },
    } satisfies AIProvider,
    { requests },
  );
}

describe('FocusLoopEngine', () => {
  let ctx: TestEngine;

  beforeEach(() => {
    ctx = createTestEngine();
  });

  afterEach(() => {
    ctx.close();
  });

  function startRead(engine: FocusLoopEngine) {
    const { session } = engine.startSession(DEMO_COURSE_ID);
    engine.dispatch({
      sessionId: session.id,
      type: 'TASK_STARTED',
      source: 'user',
      payload: { taskId: 'rbt-t1' },
    });
  }

  it('requires an unchanged preview and live session', () => {
    const { engine } = ctx;
    expect(engine.previewShrink()).toBeNull();
    startRead(engine);
    const draft = engine.previewShrink();
    if (!draft) throw new Error('missing preview');
    const edited = { ...draft, focus: { ...draft.focus, text: 'edited' } };
    expect(engine.confirmShrink(edited)).toBe(false);
    startRead(engine);
    expect(engine.confirmShrink(draft)).toBe(false);
    expect(engine.previewShrink()?.sourceEstimatedMinutes).toBe(draft.sourceEstimatedMinutes);
  });

  it('restores confirmed scope offline only for the same session', () => {
    const directory = mkdtempSync(join(tmpdir(), 'shrink-'));
    const databasePath = join(directory, 'local.sqlite');
    const first = createTestEngine({ databasePath });
    try {
      startRead(first.engine);
      const draft = first.engine.previewShrink();
      if (!draft) throw new Error('missing preview');
      expect(first.store.listShrinks(draft.sessionId)).toEqual([]);
      first.clock.advance(5000);
      expect(first.engine.confirmShrink(structuredClone(draft))).toBe(true);
      expect(first.engine.confirmShrink(draft)).toBe(false);
    } finally {
      first.close();
    }
    const second = createTestEngine({ databasePath });
    try {
      const { engine, store } = second;
      const session = engine.getCurrentSession()?.session;
      if (!session) throw new Error('missing session');
      const original = store.getCourse(DEMO_COURSE_ID);
      const task = engine.getCourse(DEMO_COURSE_ID)?.microTasks[0];
      expect(task?.estimatedMinutes).toBeLessThan(original?.microTasks[0]?.estimatedMinutes ?? 0);
      expect(task?.instructions).not.toBe(original?.microTasks[0]?.instructions);
      expect(engine.listCourses()).toContainEqual(engine.getCourse(DEMO_COURSE_ID));
      engine.endSession({ sessionId: session.id, reason: 'user' });
      engine.startSession(DEMO_COURSE_ID);
      expect(engine.getCourse(DEMO_COURSE_ID)).toEqual(original);
    } finally {
      second.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  describe('settings', () => {
    it('defaults to English, system theme, visible material, window mode and no ambient layer', () => {
      expect(ctx.engine.getSettings()).toEqual({
        locale: 'en',
        theme: 'system',
        showMaterialText: true,
        ambientSound: false,
        reminderEnabled: false,
        reminderTime: '09:00',
        onboarded: false,
        clockFormat: '24h',
        presenceMode: 'window',
        presenceShortcut: '',
        presenceMuted: false,
      });
    });

    it('remembers the chosen language', () => {
      expect(ctx.engine.setLocale('zh')).toEqual({
        locale: 'zh',
        theme: 'system',
        showMaterialText: true,
        ambientSound: false,
        reminderEnabled: false,
        reminderTime: '09:00',
        onboarded: false,
        clockFormat: '24h',
        presenceMode: 'window',
        presenceShortcut: '',
        presenceMuted: false,
      });
      expect(ctx.engine.getSettings().locale).toBe('zh');
    });

    it('remembers the chosen theme without disturbing the language', () => {
      ctx.engine.setLocale('zh');
      expect(ctx.engine.setTheme('light')).toEqual({
        locale: 'zh',
        theme: 'light',
        showMaterialText: true,
        ambientSound: false,
        reminderEnabled: false,
        reminderTime: '09:00',
        onboarded: false,
        clockFormat: '24h',
        presenceMode: 'window',
        presenceShortcut: '',
        presenceMuted: false,
      });
      expect(ctx.engine.getSettings()).toEqual({
        locale: 'zh',
        theme: 'light',
        showMaterialText: true,
        ambientSound: false,
        reminderEnabled: false,
        reminderTime: '09:00',
        onboarded: false,
        clockFormat: '24h',
        presenceMode: 'window',
        presenceShortcut: '',
        presenceMuted: false,
      });
    });

    it('remembers whether the imported text is shown, through a store that holds strings', () => {
      expect(ctx.engine.setShowMaterialText(false)).toEqual({
        locale: 'en',
        theme: 'system',
        showMaterialText: false,
        ambientSound: false,
        reminderEnabled: false,
        reminderTime: '09:00',
        onboarded: false,
        clockFormat: '24h',
        presenceMode: 'window',
        presenceShortcut: '',
        presenceMuted: false,
      });
      // `app_meta` stores strings, so the value comes back as the word rather than the primitive.
      // A guard that only accepted a real boolean would silently fall back to the default, and the
      // preference would look like it saved while never taking effect.
      expect(ctx.engine.getSettings().showMaterialText).toBe(false);
    });

    it('remembers the ambient layer, which is off until the learner asks for it', () => {
      expect(ctx.engine.getSettings().ambientSound).toBe(false);
      expect(ctx.engine.setAmbientSound(true)).toEqual({
        locale: 'en',
        theme: 'system',
        showMaterialText: true,
        ambientSound: true,
        reminderEnabled: false,
        reminderTime: '09:00',
        onboarded: false,
        clockFormat: '24h',
        presenceMode: 'window',
        presenceShortcut: '',
        presenceMuted: false,
      });
      // Stored as a word like the preference above, so it has to come back as one.
      expect(ctx.engine.getSettings().ambientSound).toBe(true);
    });

    it('remembers the clock format, and falls back when it cannot read one', () => {
      expect(ctx.engine.setClockFormat('12h')).toEqual({
        locale: 'en',
        theme: 'system',
        showMaterialText: true,
        ambientSound: false,
        reminderEnabled: false,
        reminderTime: '09:00',
        onboarded: false,
        presenceMode: 'window',
        presenceShortcut: '',
        presenceMuted: false,
        clockFormat: '12h',
      });
      expect(ctx.engine.getSettings().clockFormat).toBe('12h');
      expect(coerceClockFormat('13h')).toBe('24h');
    });

    it('defaults to window and preserves optional preferences across mode changes', () => {
      expect(ctx.engine.getSettings().presenceMode).toBe('window');
      ctx.engine.setPresenceMode('tray', 'CommandOrControl+Shift+Y', true);
      expect(ctx.engine.getSettings().presenceMode).toBe('tray');
      expect(() => ctx.engine.setPresenceMode('window', 'Ctrl+A')).toThrow();
      expect(ctx.engine.getSettings().presenceMode).toBe('tray');
      expect(ctx.engine.setPresenceMode('window')).toEqual({
        locale: 'en',
        theme: 'system',
        showMaterialText: true,
        ambientSound: false,
        reminderEnabled: false,
        reminderTime: '09:00',
        onboarded: false,
        clockFormat: '24h',
        presenceMode: 'window',
        presenceShortcut: 'CommandOrControl+Shift+Y',
        presenceMuted: true,
      });
      expect(ctx.engine.getSettings().presenceMode).toBe('window');
      // A stored value nobody implements is the default, not a mode that half-works.
      expect(coercePresenceMode('menu-bar')).toBe('window');
      expect(ctx.engine.setPresenceMode('tray', '', false)).toMatchObject({
        presenceShortcut: '',
        presenceMuted: false,
      });
    });

    it('ignores a language nobody wrote wording for', () => {
      ctx.engine.setLocale('fr' as never);
      expect(ctx.engine.getSettings().locale).toBe('en');
    });

    it('ignores a theme nobody implemented', () => {
      ctx.engine.setTheme('sepia' as never);
      expect(ctx.engine.getSettings().theme).toBe('system');
    });

    it('remembers the daily reminder, off by default, and refuses an unreadable time', () => {
      expect(ctx.engine.getSettings().reminderEnabled).toBe(false);
      expect(ctx.engine.getSettings().reminderTime).toBe('09:00');

      ctx.engine.setReminderEnabled(true);
      ctx.engine.setReminderTime('18:30');
      expect(ctx.engine.getSettings().reminderEnabled).toBe(true);
      expect(ctx.engine.getSettings().reminderTime).toBe('18:30');

      // `HH:MM` or the default: the stored time is the one the shell can fire on.
      ctx.engine.setReminderTime('25:00');
      expect(ctx.engine.getSettings().reminderTime).toBe('09:00');
    });

    it('remembers that the first-run questionnaire has been answered', () => {
      expect(ctx.engine.getSettings().onboarded).toBe(false);
      expect(ctx.engine.setOnboarded(true).onboarded).toBe(true);
      expect(ctx.engine.getSettings().onboarded).toBe(true);
    });
  });

  describe('mood', () => {
    it('is empty until the day is answered, then holds one answer per day', () => {
      expect(ctx.engine.getMood()).toBeNull();

      const saved = ctx.engine.saveMood({ mood: 4, note: 'good day' });
      expect(saved.mood).toBe(4);
      expect(saved.note).toBe('good day');
      expect(ctx.engine.getMood()).toEqual(saved);

      // The second answer replaces the first rather than adding a second entry for the same day.
      ctx.engine.saveMood({ mood: 2, note: '' });
      expect(ctx.engine.getMood()?.mood).toBe(2);
      expect(ctx.engine.listMoods()).toHaveLength(1);
    });

    it('refuses a value the screen does not offer', () => {
      expect(() => ctx.engine.saveMood({ mood: 6, note: '' })).toThrowError(/between 1 and 5/);
      expect(() => ctx.engine.saveMood({ mood: 0, note: '' })).toThrowError(/between 1 and 5/);
    });

    it('bounds the note rather than storing an essay', () => {
      const saved = ctx.engine.saveMood({ mood: 3, note: 'x'.repeat(1_000) });
      expect(saved.note).toHaveLength(280);
    });
  });

  describe('insights', () => {
    it('returns an empty window before anything has been recorded', () => {
      const summary = ctx.engine.getInsights('week');
      expect(summary.range).toBe('week');
      expect(summary.totalMs).toBe(0);
      expect(summary.sessionCount).toBe(0);
      expect(summary.daily).toHaveLength(7);
    });

    it('aggregates a real session out of the stored event log', () => {
      const session = ctx.engine.startSession(DEMO_COURSE_ID).session;
      ctx.engine.dispatch({
        sessionId: session.id,
        type: 'TASK_STARTED',
        source: 'user',
        payload: { taskId: 'rbt-t1' },
      });
      ctx.clock.advance(30_000);
      ctx.engine.dispatch({
        sessionId: session.id,
        type: 'TASK_COMPLETED',
        source: 'user',
        payload: { taskId: 'rbt-t1' },
      });

      const summary = ctx.engine.getInsights('session');
      expect(summary.sessionCount).toBe(1);
      /*
       * Witnessed time, which for this fixture happens to equal the session's length: both stretches are
       * under the idle threshold. A fixture three minutes wide would read 120_000, not its own length.
       */
      expect(summary.totalMs).toBe(30_000);
      expect(summary.tasksCompleted).toBe(1);
      expect(summary.stateShares.reduce((sum, s) => sum + s.durationMs, 0)).toBe(summary.totalMs);
      expect(summary.courseShares[0]?.title).toBe('Red-black trees: the basics');
    });

    it('counts an interruption from the checkpoint it produced', () => {
      const { session } = ctx.engine.startSession(DEMO_COURSE_ID);
      ctx.engine.dispatch({
        sessionId: session.id,
        type: 'TASK_STARTED',
        source: 'user',
        payload: { taskId: 'rbt-t1' },
      });
      ctx.engine.dispatch({
        sessionId: session.id,
        type: 'TASK_COMPLETED',
        source: 'user',
        payload: { taskId: 'rbt-t1' },
      });
      ctx.engine.simulate({ command: 'distraction', sessionId: session.id });
      ctx.clock.advance(30_000);
      ctx.engine.simulate({ command: 'return', sessionId: session.id });

      const summary = ctx.engine.getInsights('session');
      expect(summary.interruptions).toBe(1);
      expect(summary.daily.find((day) => day.interruptions > 0)?.interruptions).toBe(1);
    });

    it('defaults to the week window', () => {
      expect(ctx.engine.getInsights().range).toBe('week');
    });
  });

  describe('catalogue', () => {
    it('seeds the built-in demo course exactly once', () => {
      ctx.engine.seedBuiltInCourses();
      expect(ctx.engine.listCourses()).toHaveLength(1);
      expect(ctx.engine.getCourse(DEMO_COURSE_ID)?.microTasks).toHaveLength(5);
    });

    it('exposes the demo course shape required by the golden path', () => {
      const course = ctx.engine.getCourse(DEMO_COURSE_ID);
      expect(course?.concepts.length).toBeGreaterThanOrEqual(3);
      expect(course?.microTasks.length).toBeGreaterThanOrEqual(5);
      expect(course?.quizzes.length).toBeGreaterThanOrEqual(2);
    });

    it('returns null for an unknown course', () => {
      expect(ctx.engine.getCourse('nope')).toBeNull();
    });
  });

  describe('material import', () => {
    it('imports a markdown file into a course with tasks', () => {
      const result = ctx.engine.importMaterial(
        'notes.md',
        '# Sorting\n\n' + 'a'.repeat(200) + '\n\n## Merge sort\n\n' + 'b'.repeat(200),
      );
      expect(result.title).toBe('Sorting');
      expect(result.conceptsCreated).toBeGreaterThan(0);
      expect(result.microTasksCreated).toBeGreaterThan(0);
    });

    it('does not duplicate a course when the same material is imported twice', () => {
      const content = '# Same\n\n' + 'x'.repeat(200);
      const first = ctx.engine.importMaterial('same.md', content);
      const second = ctx.engine.importMaterial('same.md', content);
      expect(second.materialId).toBe(first.materialId);
      expect(second.conceptsCreated).toBe(0);
      expect(ctx.engine.listCourses()).toHaveLength(2); // demo + imported
    });

    it('propagates parser warnings', () => {
      const result = ctx.engine.importMaterial('empty.txt', '   ');
      expect(result.warnings.length).toBeGreaterThan(0);
    });
  });

  /*
   * The wording of a course the app writes itself follows the language the learner chose, and the two
   * paths that write one — the built-in seed and an import — have to consult the same bundle. A copy
   * that is not wired through shows up here as an English course inside a Chinese window.
   */
  describe('the wording courses are written in', () => {
    const markingCopy = (tag: string): CourseCopy => ({
      task: { ...DEFAULT_TASK_COPY, readTitle: (heading) => `${tag} ${heading}` },
      demo: { ...DEFAULT_DEMO_COPY, title: `${tag} course` },
    });

    const NOTES = '# Sorting\n\n' + 'a'.repeat(200) + '\n\n## Merge sort\n\n' + 'b'.repeat(200);

    const localEngine = (): TestEngine =>
      createTestEngine({ courseCopy: (locale) => markingCopy(locale) });

    const importedCourse = (local: TestEngine): Course | undefined =>
      local.engine.listCourses().find((course) => course.id !== DEMO_COURSE_ID);

    it('seeds the built-in course in the copy for the locale in force', () => {
      const local = localEngine();
      try {
        expect(local.engine.getCourse(DEMO_COURSE_ID)?.title).toBe('en course');

        local.engine.setLocale('zh');
        local.engine.refreshAuthoredCourses();
        expect(local.engine.getCourse(DEMO_COURSE_ID)?.title).toBe('zh course');

        // Switching back is the same path, and the ids never move.
        local.engine.setLocale('en');
        local.engine.refreshAuthoredCourses();
        expect(local.engine.getCourse(DEMO_COURSE_ID)?.title).toBe('en course');
        expect(local.engine.getCourse(DEMO_COURSE_ID)?.microTasks).toHaveLength(5);
      } finally {
        local.close();
      }
    });

    it('generates an imported course in the copy for the locale in force', () => {
      const local = localEngine();
      try {
        local.engine.setLocale('zh');
        local.engine.importMaterial('notes.md', NOTES);
        expect(importedCourse(local)?.microTasks[0]?.title).toBe('zh Merge sort');
      } finally {
        local.close();
      }
    });

    it('re-words a course that was generated in the other language', () => {
      const local = localEngine();
      try {
        local.engine.importMaterial('notes.md', NOTES);
        const before = importedCourse(local);
        expect(before?.microTasks[0]?.title).toBe('en Merge sort');

        /*
         * The learner's own rows are not what moved. This is the whole reason regenerating is safe:
         * every id is a function of the material, so the session, its completions and its checkpoints
         * still point at the step they were about, and only the words around them changed.
         */
        local.engine.setLocale('zh');
        local.engine.refreshAuthoredCourses();
        const after = importedCourse(local);
        expect(after?.microTasks.map((task) => task.id)).toEqual(
          before?.microTasks.map((task) => task.id),
        );
        expect(after?.concepts.map((concept) => concept.id)).toEqual(
          before?.concepts.map((concept) => concept.id),
        );
        expect(after?.microTasks[0]?.title).toBe('zh Merge sort');
      } finally {
        local.close();
      }
    });

    it('re-writes an imported course in place rather than adding a second one', () => {
      const local = localEngine();
      try {
        local.engine.importMaterial('notes.md', NOTES);
        local.engine.refreshAuthoredCourses();
        local.engine.setLocale('zh');
        local.engine.refreshAuthoredCourses();

        expect(
          local.engine.listCourses().filter((course) => course.id !== DEMO_COURSE_ID),
        ).toHaveLength(1);
      } finally {
        local.close();
      }
    });
  });

  /*
   * Answering the quiz a step asks, and saying what you came up with (#…).
   *
   * The two halves of the loop that did not exist: the app could not produce a `QUIZ_CORRECT` at all
   * after the simulator bar was removed, and a completion carried nothing but a task id, so the
   * checkpoint's "mastered" list and the agent's view of the session were built on clicks. These are
   * the tests that fail if either half goes back to being decorative.
   */
  describe('answering a step', () => {
    const startQuizStep = (): string => {
      const session = ctx.engine.startSession(DEMO_COURSE_ID).session;
      // `rbt-t4` is the demo course's quiz step, and `rbt-q1` is its quiz with the answer at index 1.
      ctx.engine.dispatch({
        sessionId: session.id,
        type: 'TASK_STARTED',
        source: 'user',
        payload: { taskId: 'rbt-t4' },
      });
      return session.id;
    };

    it('tells the learner their choice was right, and records it', () => {
      const sessionId = startQuizStep();
      const response = ctx.engine.answerQuiz({ sessionId, taskId: 'rbt-t4', choiceIndex: 1 });

      expect(response.quiz).toEqual({
        quizId: 'rbt-q1',
        correct: true,
        answerIndex: 1,
        explanation: 'The red-red rule is one of the five invariants and admits no exceptions.',
      });
      expect(response.event.type).toBe('QUIZ_CORRECT');
      expect(response.event.payload).toEqual({ taskId: 'rbt-t4', quizId: 'rbt-q1' });
      const stored = ctx.store.listEvents(sessionId).map((event) => event.type);
      expect(stored).toContain('QUIZ_CORRECT');
    });

    it('tells them it was wrong, names the right option, and records that instead', () => {
      const sessionId = startQuizStep();
      const response = ctx.engine.answerQuiz({ sessionId, taskId: 'rbt-t4', choiceIndex: 0 });

      expect(response.quiz).toMatchObject({ correct: false, answerIndex: 1 });
      expect(response.event.type).toBe('QUIZ_INCORRECT');
      expect(ctx.store.listEvents(sessionId).map((event) => event.type)).toContain(
        'QUIZ_INCORRECT',
      );
    });

    /*
     * The refusal, which is the half that keeps the record honest. A choice that is not an option did
     * not come from this screen, and writing "incorrect" for it would put a wrong answer against the
     * learner for a question they were never asked.
     */
    it('refuses a choice that is not one of the options, and writes nothing', () => {
      const sessionId = startQuizStep();
      expect(() =>
        ctx.engine.answerQuiz({ sessionId, taskId: 'rbt-t4', choiceIndex: 7 }),
      ).toThrowError(expect.objectContaining({ code: 'quiz-not-answerable' }));
      expect(ctx.store.listEvents(sessionId).map((event) => event.type)).not.toContain(
        'QUIZ_INCORRECT',
      );
    });

    /*
     * Only the step in front of the learner. `rbt-t3` has a quiz of its own (`rbt-q2`), so this is a
     * real quiz being refused — not a missing one — which is the case that would otherwise move the
     * state machine on the strength of a question the learner cannot see.
     */
    it('refuses a quiz for a step the learner is not on', () => {
      const sessionId = startQuizStep();
      expect(() =>
        ctx.engine.answerQuiz({ sessionId, taskId: 'rbt-t3', choiceIndex: 0 }),
      ).toThrowError(expect.objectContaining({ code: 'quiz-not-answerable' }));
    });

    it('refuses a step that asks no quiz at all', () => {
      const session = ctx.engine.startSession(DEMO_COURSE_ID).session;
      ctx.engine.dispatch({
        sessionId: session.id,
        type: 'TASK_STARTED',
        source: 'user',
        payload: { taskId: 'rbt-t1' },
      });
      expect(() =>
        ctx.engine.answerQuiz({ sessionId: session.id, taskId: 'rbt-t1', choiceIndex: 0 }),
      ).toThrowError(expect.objectContaining({ code: 'quiz-not-answerable' }));
    });
  });

  describe('what a completion carries', () => {
    const completedEvent = (sessionId: string): LearningEvent | undefined =>
      ctx.store.listEvents(sessionId).find((event) => event.type === 'TASK_COMPLETED');

    /*
     * The answer, narrowed out of the event union.
     *
     * Reading `payload['answer']` off a `LearningEvent` was an implicit `any` the moment a second event
     * type carried the learner's prose: the union's payload is whatever each member says it is, and only
     * `TASK_COMPLETED` has this field. Narrowing on the discriminant keeps the read typed, and returns
     * `undefined` for the absent case so a missing answer fails as a missing answer rather than as
     * arithmetic on `"undefined"`.
     */
    const completedAnswer = (sessionId: string): string | undefined => {
      const event = completedEvent(sessionId);
      return event?.type === 'TASK_COMPLETED' ? event.payload.answer : undefined;
    };

    it('stores the learner’s answer with the step they finished', () => {
      const session = ctx.engine.startSession(DEMO_COURSE_ID).session;
      ctx.engine.dispatch({
        sessionId: session.id,
        type: 'TASK_COMPLETED',
        source: 'user',
        payload: { taskId: 'rbt-t1', answer: '  Every left descendant is smaller.  ' },
      });

      expect(completedEvent(session.id)?.payload).toEqual({
        taskId: 'rbt-t1',
        answer: 'Every left descendant is smaller.',
      });
    });

    /*
     * "They wrote nothing" is the absence of the field, not a blank string. A model shown `answer: ''`
     * would read an answer that happened to be empty, and every later reader would have to know that the
     * two meant the same thing.
     */
    it('leaves the answer out when there is nothing to carry', () => {
      const session = ctx.engine.startSession(DEMO_COURSE_ID).session;
      for (const payload of [
        { taskId: 'rbt-t1' },
        { taskId: 'rbt-t1', answer: '   ' },
        { taskId: 'rbt-t1', answer: 42 },
      ]) {
        ctx.engine.dispatch({
          sessionId: session.id,
          type: 'TASK_COMPLETED',
          source: 'user',
          payload,
        });
      }

      for (const event of ctx.store
        .listEvents(session.id)
        .filter((entry) => entry.type === 'TASK_COMPLETED')) {
        expect(event.payload).toEqual({ taskId: 'rbt-t1' });
      }
    });

    it('cuts an answer longer than the record keeps', () => {
      const session = ctx.engine.startSession(DEMO_COURSE_ID).session;
      ctx.engine.dispatch({
        sessionId: session.id,
        type: 'TASK_COMPLETED',
        source: 'user',
        payload: { taskId: 'rbt-t1', answer: 'x'.repeat(LEARNER_ANSWER_CHARACTERS + 500) },
      });

      expect(completedAnswer(session.id)).toBe('x'.repeat(LEARNER_ANSWER_CHARACTERS));
    });
  });

  describe('agent context', () => {
    /*
     * `buildAgentContext` is covered directly in its own spec. These cover `getAgentContext`, which had
     * no test at all — and which is the only place the material lookup, the event log and the
     * checkpoint are joined up. A regression in that wiring would have been invisible.
     */
    it('has nothing to be about before a session starts', () => {
      const report = ctx.engine.getAgentContext();

      expect(report.context).toBeNull();
      expect(report.omissions[0]?.field).toBe('session');
    });

    it('gathers the course, the material and the log for the running session', () => {
      ctx.engine.importMaterial(
        'notes.md',
        '# Sorting\n\n' + 'a'.repeat(200) + '\n\n## Merge sort\n\n' + 'b'.repeat(200),
      );
      const imported = ctx.engine.listCourses().find((course) => course.id !== DEMO_COURSE_ID);
      const { session } = ctx.engine.startSession(imported!.id);

      /*
       * A task has to be under way before there is a concept, and therefore before there is a section
       * to excerpt. That is the design, not an accident: before the learner has started anything, the
       * agent is told nothing about the material rather than being handed the first section of it.
       */
      const firstTask = imported!.microTasks[0]!;
      ctx.engine.dispatch({
        sessionId: session.id,
        type: 'TASK_STARTED',
        source: 'user',
        payload: { taskId: firstTask.id },
      });
      const checkpoint = ctx.engine.createCheckpoint(session.id);

      const report = ctx.engine.getAgentContext();

      expect(report.context?.session.sessionId).toBe(session.id);
      expect(report.context?.task.taskId).toBe(firstTask.id);
      /*
       * Asserted against a real checkpoint. The commit that added these tests claimed they covered
       * "the only place the material lookup, the event log and the checkpoint are joined up" while no
       * assertion read the checkpoint at all — a regression passing `null` through would have left
       * every other line here green, and the resume capability would lose its input silently.
       *
       * The report carries the bounded projection, not the persistence record: same facts the agent
       * needs, none of the ids that would widen the boundary.
       */
      expect(report.context?.checkpoint).toMatchObject({
        currentTaskTitle: checkpoint.currentTaskTitle,
        courseStep: checkpoint.courseStep,
        frictionState: checkpoint.frictionState,
      });
      expect(report.context?.checkpoint).not.toHaveProperty('id');
      expect(report.context?.checkpoint).not.toHaveProperty('sessionId');
      // The point of the wiring test: a real document is found, and its text reaches the agent.
      expect(report.context?.material.materialId).not.toBeNull();
      expect(report.context?.material.text.length).toBeGreaterThan(0);
      expect(report.context?.recentEvents.length).toBeGreaterThan(0);
      expect(
        report.context?.recentEvents.every((event) => !('sessionId' in event) && !('id' in event)),
      ).toBe(true);
      expect(report.context?.task.totalSteps).toBeGreaterThan(0);
    });

    it('projects hostile stored event payloads before returning the shared context report', () => {
      const { session } = ctx.engine.startSession(DEMO_COURSE_ID);
      ctx.engine.dispatch({
        sessionId: session.id,
        type: 'TAB_LEFT',
        source: 'extension',
        payload: {
          origin: 'https://private.example',
          url: 'https://private.example/private?token=secret',
          formValue: 'FORM_SECRET',
        },
      });

      const report = ctx.engine.getAgentContext();
      const serialized = JSON.stringify(report);

      expect(report.context?.recentEvents.length).toBeGreaterThan(0);
      expect(report.context?.recentEvents.at(-1)).toMatchObject({ type: 'TAB_LEFT' });
      expect(report.context?.recentEvents.at(-1)?.payload).toEqual({});
      expect(serialized).not.toContain('FORM_SECRET');
      expect(serialized).not.toContain('token=secret');
    });

    it('assembles context only from the active course when other courses contain private text', () => {
      ctx.engine.importMaterial(
        'other.md',
        '# Other course\n\n## Private section\n\nOTHER_COURSE_SECRET '.repeat(12),
      );
      ctx.engine.importMaterial(
        'current.md',
        '# Current course\n\n## Current section\n\nCURRENT_COURSE_TEXT '.repeat(12),
      );
      const current = ctx.engine.listCourses().find((course) => course.title === 'Current course');
      expect(current).toBeDefined();

      const { session } = ctx.engine.startSession(current!.id);
      const task = current!.microTasks[0]!;
      ctx.engine.dispatch({
        sessionId: session.id,
        type: 'TASK_STARTED',
        source: 'user',
        payload: { taskId: task.id },
      });

      const report = ctx.engine.getAgentContext();
      const serialized = JSON.stringify(report);

      expect(serialized).toContain('CURRENT_COURSE_TEXT');
      expect(serialized).not.toContain('OTHER_COURSE_SECRET');
      expect(report.omissions.some((item) => item.field === 'courses')).toBe(true);
    });

    it('has no section to give before a task is under way, and says so', () => {
      ctx.engine.importMaterial('notes.md', '# Sorting\n\n' + 'a'.repeat(200));
      const imported = ctx.engine.listCourses().find((course) => course.id !== DEMO_COURSE_ID);
      const { session } = ctx.engine.startSession(imported!.id);

      const report = ctx.engine.getAgentContext();

      // The document is found, so the wiring ran; there is simply nothing to excerpt yet.
      expect(report.context?.session.sessionId).toBe(session.id);
      expect(report.context?.material.materialId).not.toBeNull();
      expect(report.context?.material.text).toBe('');
      expect(report.omissions).toContainEqual({
        field: 'material',
        detail: 'no concept is current, so no section was chosen',
      });
    });
  });

  describe('stuck reasons (AG2)', () => {
    it('does not create a rescue card when the learner does not provide a reason', () => {
      const { session } = ctx.engine.startSession(DEMO_COURSE_ID);
      const response = ctx.engine.dispatch({
        sessionId: session.id,
        type: 'HELP_REQUESTED',
        source: 'user',
        payload: {},
      });
      expect(response.rescue).toBeNull();
      expect(ctx.engine.getPendingRescue(session.id)).toBeNull();
    });

    it('ignores an unknown rescue resolution and does not treat Continue as acceptance', () => {
      const { session } = ctx.engine.startSession(DEMO_COURSE_ID);
      const asked = ctx.engine.dispatch({
        sessionId: session.id,
        type: 'HELP_REQUESTED',
        source: 'user',
        payload: { reason: 'went-wrong' },
      });
      expect(asked.rescue?.phase).toBe('offered');
      expect(
        ctx.engine.resolveRescue({
          sessionId: session.id,
          interventionId: 'missing-intervention',
          resolution: 'accept',
        }),
      ).toMatchObject({ outcome: null });
      expect(
        ctx.engine.resolveRescue({
          sessionId: session.id,
          interventionId: asked.interventionId!,
          resolution: 'continue',
        }),
      ).toMatchObject({ outcome: null, rescue: { phase: 'offered' } });
      expect(ctx.engine.listOutcomes(session.id)).toHaveLength(0);
    });

    it('dismisses an offered rescue once and keeps the saved outcome on replay', () => {
      const { session } = ctx.engine.startSession(DEMO_COURSE_ID);
      const asked = ctx.engine.dispatch({
        sessionId: session.id,
        type: 'HELP_REQUESTED',
        source: 'user',
        payload: { reason: 'went-wrong' },
      });
      const request = {
        sessionId: session.id,
        interventionId: asked.interventionId!,
        resolution: 'dismiss' as const,
      };
      const dismissed = ctx.engine.resolveRescue(request);
      expect(dismissed.outcome?.dismissed).toBe(true);
      expect(dismissed.rescue).toBeNull();
      expect(ctx.engine.resolveRescue(request).outcome).toEqual(dismissed.outcome);
      expect(ctx.engine.listOutcomes(session.id)).toHaveLength(1);
    });

    it('narrows the task to a two-minute first step when MICRO_START is accepted', () => {
      const { session } = ctx.engine.startSession(DEMO_COURSE_ID);
      // The stored course, which the narrowing must leave exactly as it found it.
      const stored = ctx.store.getCourse(DEMO_COURSE_ID)!.microTasks[0]!;
      ctx.engine.dispatch({
        sessionId: session.id,
        type: 'TASK_STARTED',
        source: 'user',
        payload: { taskId: stored.id },
      });
      const asked = ctx.engine.dispatch({
        sessionId: session.id,
        type: 'HELP_REQUESTED',
        source: 'user',
        payload: { reason: 'cannot-start', taskId: stored.id },
      });
      expect(asked.rescue?.decision.action).toBe('MICRO_START');

      ctx.engine.resolveRescue({
        sessionId: session.id,
        interventionId: asked.interventionId!,
        resolution: 'accept',
      });

      const served = ctx.engine.getCourse(DEMO_COURSE_ID)!.microTasks[0]!;
      expect(served).toMatchObject({
        id: stored.id,
        instructions: 'in-order traversal is sorted',
        estimatedMinutes: 2,
      });
      expect(
        ctx.engine.listCourses().find((item) => item.id === DEMO_COURSE_ID)?.microTasks[0],
      ).toEqual(served);
      expect(ctx.store.getCourse(DEMO_COURSE_ID)!.microTasks[0]).toEqual(stored);

      // Accepted through the confirmation envelope: one proposal, executed once, with an audit event.
      const proposal = ctx.store.getAgentProposalByIdempotencyKey(
        `task-rewrite:MICRO_START:${session.id}:${stored.id}`,
      );
      expect(proposal?.status).toBe('executed');
      expect(
        ctx.engine
          .listEvents(session.id)
          .filter((event) => event.type === 'AGENT_PROPOSAL_EXECUTED'),
      ).toHaveLength(1);
      /*
       * The rescue's own rewrite is *not* announced as pending (#209): the tap on Accept was the
       * confirmation, so there is nothing for a dialog to wait for — pushing one would offer the
       * learner a change that has already happened.
       */
      expect(
        ctx.engine
          .listEvents(session.id)
          .filter((event) => event.type === 'AGENT_PROPOSAL_PROPOSED'),
      ).toHaveLength(0);
    });

    it('changes the task once when the learner accepts the same rescue twice', () => {
      const { session } = ctx.engine.startSession(DEMO_COURSE_ID);
      const stored = ctx.store.getCourse(DEMO_COURSE_ID)!.microTasks[0]!;
      ctx.engine.dispatch({
        sessionId: session.id,
        type: 'TASK_STARTED',
        source: 'user',
        payload: { taskId: stored.id },
      });
      const asked = ctx.engine.dispatch({
        sessionId: session.id,
        type: 'HELP_REQUESTED',
        source: 'user',
        payload: { reason: 'cannot-start', taskId: stored.id },
      });
      const request = {
        sessionId: session.id,
        interventionId: asked.interventionId!,
        resolution: 'accept' as const,
      };
      ctx.engine.resolveRescue(request);
      const once = ctx.engine.getCourse(DEMO_COURSE_ID)!.microTasks[0]!;
      expect(once.estimatedMinutes).toBe(2);
      ctx.engine.resolveRescue(request);

      expect(ctx.engine.getCourse(DEMO_COURSE_ID)!.microTasks[0]).toEqual(once);
      expect(
        ctx.engine
          .listEvents(session.id)
          .filter((event) => event.type === 'AGENT_PROPOSAL_EXECUTED'),
      ).toHaveLength(1);
    });

    it('leaves the task alone when the rescue is dismissed instead', () => {
      const { session } = ctx.engine.startSession(DEMO_COURSE_ID);
      const stored = ctx.store.getCourse(DEMO_COURSE_ID)!.microTasks[0]!;
      ctx.engine.dispatch({
        sessionId: session.id,
        type: 'TASK_STARTED',
        source: 'user',
        payload: { taskId: stored.id },
      });
      const asked = ctx.engine.dispatch({
        sessionId: session.id,
        type: 'HELP_REQUESTED',
        source: 'user',
        payload: { reason: 'cannot-start', taskId: stored.id },
      });
      ctx.engine.resolveRescue({
        sessionId: session.id,
        interventionId: asked.interventionId!,
        resolution: 'dismiss',
      });

      expect(ctx.engine.getCourse(DEMO_COURSE_ID)).toEqual(ctx.store.getCourse(DEMO_COURSE_ID));
      expect(
        ctx.engine
          .listEvents(session.id)
          .filter((event) => event.type === 'AGENT_PROPOSAL_EXECUTED'),
      ).toHaveLength(0);
    });

    it('gives the whole task back once the learner is no longer on it', () => {
      const { session } = ctx.engine.startSession(DEMO_COURSE_ID);
      const stored = ctx.store.getCourse(DEMO_COURSE_ID)!.microTasks[0]!;
      ctx.engine.dispatch({
        sessionId: session.id,
        type: 'TASK_STARTED',
        source: 'user',
        payload: { taskId: stored.id },
      });
      const asked = ctx.engine.dispatch({
        sessionId: session.id,
        type: 'HELP_REQUESTED',
        source: 'user',
        payload: { reason: 'cannot-start', taskId: stored.id },
      });
      ctx.engine.resolveRescue({
        sessionId: session.id,
        interventionId: asked.interventionId!,
        resolution: 'accept',
      });
      expect(ctx.engine.getCourse(DEMO_COURSE_ID)!.microTasks[0]?.estimatedMinutes).toBe(2);

      ctx.engine.dispatch({
        sessionId: session.id,
        type: 'TASK_COMPLETED',
        source: 'user',
        payload: { taskId: stored.id },
      });

      // Nothing was undone, because nothing was overwritten: the task is simply not narrow any more.
      expect(ctx.engine.getCourse(DEMO_COURSE_ID)!.microTasks[0]).toEqual(stored);
    });

    it('gives the whole task back when the learner continues it instead of the step', () => {
      const { session } = ctx.engine.startSession(DEMO_COURSE_ID);
      const stored = ctx.store.getCourse(DEMO_COURSE_ID)!.microTasks[0]!;
      ctx.engine.dispatch({
        sessionId: session.id,
        type: 'TASK_STARTED',
        source: 'user',
        payload: { taskId: stored.id },
      });
      const asked = ctx.engine.dispatch({
        sessionId: session.id,
        type: 'HELP_REQUESTED',
        source: 'user',
        payload: { reason: 'cannot-start', taskId: stored.id },
      });
      ctx.engine.resolveRescue({
        sessionId: session.id,
        interventionId: asked.interventionId!,
        resolution: 'accept',
      });
      expect(ctx.engine.getCourse(DEMO_COURSE_ID)!.microTasks[0]?.estimatedMinutes).toBe(2);

      ctx.engine.resolveRescue({
        sessionId: session.id,
        interventionId: asked.interventionId!,
        resolution: 'continue',
      });

      expect(ctx.engine.getCourse(DEMO_COURSE_ID)!.microTasks[0]).toEqual(stored);
    });

    it('splits the task into its grounded steps when SIMPLIFY is accepted', () => {
      const { session } = ctx.engine.startSession(DEMO_COURSE_ID);
      // The six-minute practice task is the first one long enough to hold more than one step.
      const stored = ctx.store
        .getCourse(DEMO_COURSE_ID)!
        .microTasks.find((item) => item.id === 'rbt-t3')!;
      ctx.engine.dispatch({
        sessionId: session.id,
        type: 'TASK_STARTED',
        source: 'user',
        payload: { taskId: stored.id },
      });
      const asked = ctx.engine.dispatch({
        sessionId: session.id,
        type: 'HELP_REQUESTED',
        source: 'user',
        payload: { reason: 'too-big', taskId: stored.id },
      });
      expect(asked.rescue?.decision.action).toBe('SIMPLIFY');

      ctx.engine.resolveRescue({
        sessionId: session.id,
        interventionId: asked.interventionId!,
        resolution: 'accept',
      });

      const served = ctx.engine
        .getCourse(DEMO_COURSE_ID)!
        .microTasks.find((item) => item.id === stored.id)!;
      // One step per grounded key point, at the steps' own total rather than the task's.
      expect(served.instructions).toBe(
        'left rotation moves the pivot down-right\n\nrotations are O(1)',
      );
      expect(served.estimatedMinutes).toBe(4);
      expect(ctx.store.getCourse(DEMO_COURSE_ID)!.microTasks[2]).toEqual(stored);
      // The learner's own order is what it was: a split splits one task, it does not resequence them.
      expect(ctx.engine.getCourse(DEMO_COURSE_ID)!.microTasks.map((item) => item.id)).toEqual(
        ctx.store.getCourse(DEMO_COURSE_ID)!.microTasks.map((item) => item.id),
      );
      expect(
        ctx.store.getAgentProposalByIdempotencyKey(
          `task-rewrite:SIMPLIFY:${session.id}:${stored.id}`,
        )?.status,
      ).toBe('executed');
    });

    it('leaves a task that cannot hold two steps whole instead of calling one step a split', () => {
      const { session } = ctx.engine.startSession(DEMO_COURSE_ID);
      // Three minutes is one two-minute step and nothing more, so there is no split to offer: the task
      // stays as it is rather than being narrowed under the name of a plan.
      const stored = ctx.store.getCourse(DEMO_COURSE_ID)!.microTasks[0]!;
      ctx.engine.dispatch({
        sessionId: session.id,
        type: 'TASK_STARTED',
        source: 'user',
        payload: { taskId: stored.id },
      });
      const asked = ctx.engine.dispatch({
        sessionId: session.id,
        type: 'HELP_REQUESTED',
        source: 'user',
        payload: { reason: 'too-big', taskId: stored.id },
      });
      ctx.engine.resolveRescue({
        sessionId: session.id,
        interventionId: asked.interventionId!,
        resolution: 'accept',
      });

      expect(ctx.engine.getCourse(DEMO_COURSE_ID)!.microTasks[0]).toEqual(stored);
      expect(
        ctx.store.getAgentProposalByIdempotencyKey(
          `task-rewrite:SIMPLIFY:${session.id}:${stored.id}`,
        ),
      ).toBeNull();
      // The offer still stands, which is what keeps the deterministic plan working offline.
      expect(ctx.engine.getPendingRescue(session.id)?.phase).toBe('active');
    });

    it('answers a reasoned help request through the engine, not only in the policy package', () => {
      /*
       * `docs/testing.md` asks agent-core to prove every policy rule *through the engine*, and the
       * reason is that the policy's inputs are assembled here — `recentEvents` and `shownInterventions`
       * come from this layer. A rule can therefore be correct in the policy package and never fire in a
       * real session, which is exactly what a unit test of the policy cannot notice.
       */
      const { session } = ctx.engine.startSession(DEMO_COURSE_ID);
      const response = ctx.engine.dispatch({
        sessionId: session.id,
        type: 'HELP_REQUESTED',
        source: 'user',
        payload: { reason: 'tired' },
      });

      expect(response.decision?.action).toBe('BREAK');
      expect(response.rescue?.phase).toBe('offered');
      expect(response.rescue?.plan).toBeNull();
    });

    it('persists accept and Continue times and restores the accepted rescue', () => {
      const { session } = ctx.engine.startSession(DEMO_COURSE_ID);
      ctx.engine.dispatch({
        sessionId: session.id,
        type: 'TASK_STARTED',
        source: 'user',
        payload: { taskId: 'rbt-t1' },
      });
      const response = ctx.engine.dispatch({
        sessionId: session.id,
        type: 'HELP_REQUESTED',
        source: 'user',
        payload: { reason: 'went-wrong', taskId: 'rbt-t1' },
      });
      expect(response.rescue?.decision.action).toBe('HINT');
      const accepted = ctx.engine.resolveRescue({
        sessionId: session.id,
        interventionId: response.interventionId!,
        resolution: 'accept',
      });
      expect(accepted.rescue?.phase).toBe('active');
      expect(accepted.rescue?.plan?.steps).toHaveLength(2);
      expect(ctx.engine.getPendingRescue(session.id)?.phase).toBe('active');
      ctx.clock.advance(60_000);
      const continued = ctx.engine.resolveRescue({
        sessionId: session.id,
        interventionId: response.interventionId!,
        resolution: 'continue',
      });
      expect(continued.rescue).toBeNull();
      expect(continued.outcome?.acceptedAt).toBe(ctx.clock.now().replace('00:01:00', '00:00:00'));
      expect(continued.outcome?.continuedAt).toBe(ctx.clock.now());
      const replay = ctx.engine.resolveRescue({
        sessionId: session.id,
        interventionId: response.interventionId!,
        resolution: 'continue',
      });
      expect(replay.outcome).toEqual(continued.outcome);
      expect(ctx.engine.listOutcomes(session.id)).toHaveLength(1);
    });

    it('keeps the learner on the same task and step through a three minute break', () => {
      const { session } = ctx.engine.startSession(DEMO_COURSE_ID);
      ctx.engine.dispatch({
        sessionId: session.id,
        type: 'TASK_STARTED',
        source: 'user',
        payload: { taskId: 'rbt-t1' },
      });
      const before = ctx.engine.getCurrentSession();
      const response = ctx.engine.dispatch({
        sessionId: session.id,
        type: 'HELP_REQUESTED',
        source: 'user',
        payload: { reason: 'tired', taskId: 'rbt-t1' },
      });
      expect(response.decision?.action).toBe('BREAK');
      expect(response.decision?.estimatedMinutes).toBe(3);
      const accepted = ctx.engine.resolveRescue({
        sessionId: session.id,
        interventionId: response.interventionId!,
        resolution: 'accept',
      });
      expect(accepted.rescue?.plan?.estimatedMinutes).toBe(3);
      ctx.clock.advance(3 * 60_000);
      ctx.engine.resolveRescue({
        sessionId: session.id,
        interventionId: response.interventionId!,
        resolution: 'continue',
      });
      const after = ctx.engine.getCurrentSession();
      expect(after?.session.currentTaskId).toBe('rbt-t1');
      /*
       * Nothing was completed, skipped or reordered by taking a break — and the elapsed time is no
       * longer the wall clock, which is the one figure this assertion had to change for.
       *
       * Three minutes of nothing recorded is exactly the silence the app will not claim: it credits
       * the state it was in for the idle threshold and stops. The break was suggested and accepted, so
       * the learner's own account of those minutes is real — it is simply not evidence that they were
       * studying, and the focus screen's "elapsed" is study time (see `recordedSessionMs`).
       */
      expect(after?.progress).toEqual({ ...before?.progress, elapsedMs: 2 * 60_000 });
    });

    it('quotes the concept on an accepted HINT and the material on an EXAMPLE, offline', () => {
      const { session } = ctx.engine.startSession(DEMO_COURSE_ID);
      ctx.engine.dispatch({
        sessionId: session.id,
        type: 'TASK_STARTED',
        source: 'user',
        payload: { taskId: 'rbt-t1' },
      });
      const asked = ctx.engine.dispatch({
        sessionId: session.id,
        type: 'HELP_REQUESTED',
        source: 'user',
        payload: { reason: 'went-wrong', taskId: 'rbt-t1' },
      });
      expect(asked.rescue?.decision.action).toBe('HINT');
      expect(asked.rescue?.plan).toBeNull();
      const accepted = ctx.engine.resolveRescue({
        sessionId: session.id,
        interventionId: asked.interventionId!,
        resolution: 'accept',
      });
      expect(accepted.rescue?.plan?.grounding).toMatchObject({ source: 'concept-summary' });
      expect(accepted.rescue?.plan?.grounding?.text.length).toBeGreaterThan(0);
      expect(ctx.engine.getPendingRescue(session.id)?.plan?.grounding).toEqual(
        accepted.rescue?.plan?.grounding,
      );
    });

    it('reports how accepted rescues turned out, per action, from the event log', () => {
      const { session } = ctx.engine.startSession(DEMO_COURSE_ID);
      ctx.engine.dispatch({
        sessionId: session.id,
        type: 'TASK_STARTED',
        source: 'user',
        payload: { taskId: 'rbt-t1' },
      });
      const asked = ctx.engine.dispatch({
        sessionId: session.id,
        type: 'HELP_REQUESTED',
        source: 'user',
        payload: { reason: 'went-wrong', taskId: 'rbt-t1' },
      });
      const row = (): RescueOutcomeSummary | undefined =>
        ctx.engine.getDashboard().rescueOutcomes.find((item) => item.action === 'HINT');
      // Offered but not accepted: nothing was tried, so nothing is counted.
      expect(row()?.accepted).toBe(0);

      ctx.engine.resolveRescue({
        sessionId: session.id,
        interventionId: asked.interventionId!,
        resolution: 'accept',
      });
      expect(row()).toMatchObject({ accepted: 1, pending: 1, successRate: null });

      ctx.clock.advance(30_000);
      ctx.engine.dispatch({
        sessionId: session.id,
        type: 'TASK_COMPLETED',
        source: 'user',
        payload: { taskId: 'rbt-t1' },
      });
      expect(row()).toMatchObject({ accepted: 1, succeeded: 1, pending: 0, successRate: 1 });
    });

    it('resumes the step the learner was on, not the task as stored (AG5.6)', () => {
      const { session } = ctx.engine.startSession(DEMO_COURSE_ID);
      ctx.engine.dispatch({
        sessionId: session.id,
        type: 'TASK_STARTED',
        source: 'user',
        payload: { taskId: 'rbt-t1' },
      });
      const asked = ctx.engine.dispatch({
        sessionId: session.id,
        type: 'HELP_REQUESTED',
        source: 'user',
        payload: { reason: 'cannot-start', taskId: 'rbt-t1' },
      });
      ctx.engine.resolveRescue({
        sessionId: session.id,
        interventionId: asked.interventionId!,
        resolution: 'accept',
      });
      // What the learner is looking at: the narrowed step, at its own two minutes.
      const served = ctx.engine
        .getCourse(DEMO_COURSE_ID)
        ?.microTasks.find((task) => task.id === 'rbt-t1');
      expect(served?.estimatedMinutes).toBe(2);
      const step = served?.instructions ?? '';
      expect(step.length).toBeGreaterThan(0);

      ctx.engine.simulate({ command: 'distraction', sessionId: session.id });
      ctx.clock.advance(30_000);
      const response = ctx.engine.simulate({ command: 'return', sessionId: session.id });

      const card = response.resumeCard?.card;
      expect(card?.estimatedMinutes).toBe(served?.estimatedMinutes);
      expect(card?.currentStep).toBe(step);
      // The step is what the learner was in the middle of, not a second copy of the task's title.
      expect(card?.currentStep).not.toBe(response.checkpoint?.currentTaskTitle);
    });

    it('does not restore or accept a rescue after the task has changed', () => {
      const { session } = ctx.engine.startSession(DEMO_COURSE_ID);
      ctx.engine.dispatch({
        sessionId: session.id,
        type: 'TASK_STARTED',
        source: 'user',
        payload: { taskId: 'rbt-t1' },
      });
      const asked = ctx.engine.dispatch({
        sessionId: session.id,
        type: 'HELP_REQUESTED',
        source: 'user',
        payload: { taskId: 'rbt-t1', reason: 'went-wrong' },
      });
      ctx.engine.dispatch({
        sessionId: session.id,
        type: 'TASK_STARTED',
        source: 'user',
        payload: { taskId: 'rbt-t2' },
      });
      expect(ctx.engine.getPendingRescue(session.id)).toBeNull();
      const stale = ctx.engine.resolveRescue({
        sessionId: session.id,
        interventionId: asked.interventionId!,
        resolution: 'accept',
      });
      expect(stale).toMatchObject({ outcome: null, rescue: null });
      expect(ctx.engine.listOutcomes(session.id)).toHaveLength(0);
    });

    it('rejects an accept replay after its session has ended', () => {
      const firstSession = ctx.engine.startSession(DEMO_COURSE_ID).session;
      ctx.engine.dispatch({
        sessionId: firstSession.id,
        type: 'TASK_STARTED',
        source: 'user',
        payload: { taskId: 'rbt-t1' },
      });
      const asked = ctx.engine.dispatch({
        sessionId: firstSession.id,
        type: 'HELP_REQUESTED',
        source: 'user',
        payload: { taskId: 'rbt-t1', reason: 'went-wrong' },
      });
      ctx.engine.startSession(DEMO_COURSE_ID);
      const stale = ctx.engine.resolveRescue({
        sessionId: firstSession.id,
        interventionId: asked.interventionId!,
        resolution: 'accept',
      });
      expect(stale).toMatchObject({ outcome: null, rescue: null });
      expect(ctx.engine.listOutcomes(firstSession.id)).toHaveLength(0);
    });

    it('does not answer a second reasoned request that this session has already had an answer to', () => {
      // The request stays the most recent event after it is answered, so without the "already answered"
      // test the same request would be answered on every subsequent dispatch.
      const { session } = ctx.engine.startSession(DEMO_COURSE_ID);
      const first = ctx.engine.dispatch({
        sessionId: session.id,
        type: 'HELP_REQUESTED',
        source: 'user',
        payload: { reason: 'too-big' },
      });
      const second = ctx.engine.dispatch({
        sessionId: session.id,
        type: 'TASK_STARTED',
        source: 'user',
        payload: { taskId: 'missing-task' },
      });

      expect(first.decision?.action).toBe('SIMPLIFY');
      expect(second.decision?.action).not.toBe('SIMPLIFY');
    });

    it('records which request the answer answered', () => {
      /*
       * The link between the answer and the request, as the store actually keeps it. The policy's own
       * test asserts the decision carries the id; this asserts the round trip — decision → saved
       * intervention → read back — because that is the part a wrong column name would break, and it is
       * the only thing standing between the learner and the same request being answered for ever.
       */
      const { session } = ctx.engine.startSession(DEMO_COURSE_ID);
      const response = ctx.engine.dispatch({
        sessionId: session.id,
        type: 'HELP_REQUESTED',
        source: 'user',
        payload: { reason: 'tired' },
      });

      const request = ctx.engine.listEvents(session.id).at(-1);
      expect(request?.type).toBe('HELP_REQUESTED');

      const shown = ctx.engine
        .listInterventions(session.id)
        .filter((item) => item.action !== 'RESUME');
      expect(shown).toHaveLength(1);
      expect(shown[0]?.answersRequestId).toBe(request?.id);
      expect(shown[0]?.id).toBe(response.interventionId);
    });

    it('records the answer even when something else is shown in the same millisecond', () => {
      /*
       * The collision that made the fix in the previous test incomplete.
       *
       * `saveIntervention` inserts and ignores a duplicate id, so two interventions sharing a session,
       * a millisecond and an action are one row. A state rule that shows a break and a `tired` request
       * that asks for one are both `BREAK`, and the clock is frozen in these tests, so they are the
       * same millisecond by construction rather than by contrivance. Whichever row loses, the request
       * is never recorded as answered — and then the answer is emitted on every later dispatch for
       * ever, which the session budget cannot stop because no new row is ever stored. The request id is
       * part of the intervention id so that the two rows cannot be the same row.
       */
      const { session } = ctx.engine.startSession(DEMO_COURSE_ID);
      const overload = ctx.engine.simulate({ command: 'overload', sessionId: session.id });
      expect(overload.decision?.action).toBe('BREAK');

      const asked = ctx.engine.dispatch({
        sessionId: session.id,
        type: 'HELP_REQUESTED',
        source: 'user',
        payload: { reason: 'tired' },
      });
      expect(asked.decision?.action).toBe('BREAK');

      const request = ctx.engine
        .listEvents(session.id)
        .filter((event) => event.type === 'HELP_REQUESTED')
        .at(-1);
      const answer = ctx.engine
        .listInterventions(session.id)
        .find((item) => item.id === asked.interventionId);

      // The row survived, and it names the request. Dropped, it would be `undefined` here.
      expect(answer).toBeDefined();
      expect(answer?.answersRequestId).toBe(request?.id);
    });
  });

  describe('session lifecycle', () => {
    it('refuses to start a session for an unknown course', () => {
      expect(() => ctx.engine.startSession('missing')).toThrow(EngineError);
    });

    it('starts a session in READY with no progress', () => {
      const { session } = ctx.engine.startSession(DEMO_COURSE_ID);
      expect(session.state).toBe('READY');
      expect(session.completedTaskIds).toEqual([]);
      expect(ctx.engine.getSessionProgress(session.id)).toMatchObject({
        completedTasks: 0,
        totalTasks: 5,
      });
    });

    it('records SESSION_STARTED as the first persisted event', () => {
      const { session } = ctx.engine.startSession(DEMO_COURSE_ID);
      const events = ctx.engine.listEvents(session.id);
      expect(events[0]?.type).toBe('SESSION_STARTED');
    });

    it('ends a session and freezes its duration', () => {
      const { session } = ctx.engine.startSession(DEMO_COURSE_ID);
      ctx.clock.advance(60_000);
      const ended = ctx.engine.endSession({ sessionId: session.id, reason: 'user' });
      expect(ended.endedAt).toBeDefined();
      expect(ended.state).toBe('READY');
      const dashboard = ctx.engine.getDashboard();
      expect(dashboard.sessionDurationMs).toBe(60_000);
    });

    /*
     * The reported defect, in the shape it was reported: a session is not ended by closing the app, so
     * a session left open over a weekend arrives here with a `startedAt` two weeks old. Both surfaces
     * that show it — the focus screen's "elapsed" and the dashboard's "session duration" — used to
     * report the whole window, which is how a learner was told their evening's work had taken 14 days.
     */
    it('reports the time studied, not the two weeks the session was left open for', () => {
      const { session } = ctx.engine.startSession(DEMO_COURSE_ID);
      // The longest silence the app stands behind on its own, with no report to bound it.
      ctx.clock.advance(120_000);
      const studied = ctx.engine.getSessionProgress(session.id)?.elapsedMs;
      expect(studied).toBe(120_000);

      // The app is closed for a fortnight. Nothing is written, because there is nothing to write.
      ctx.clock.advance(14 * 86_400_000);

      const later = ctx.engine.getSessionProgress(session.id)?.elapsedMs ?? 0;
      // The window moved by two weeks and the studied time did not move at all.
      expect(later).toBe(studied);
      expect(later).toBeLessThan(14 * 86_400_000);
      // And the dashboard agrees with the focus screen, because both read the same rebuilt timeline.
      expect(ctx.engine.getDashboard().sessionDurationMs).toBe(later);
    });

    it('reports the current session', () => {
      const { session } = ctx.engine.startSession(DEMO_COURSE_ID);
      expect(ctx.engine.getCurrentSession()?.session.id).toBe(session.id);
    });

    it('stops reporting a session once it has ended', () => {
      const { session } = ctx.engine.startSession(DEMO_COURSE_ID);
      ctx.engine.endSession({ sessionId: session.id, reason: 'user' });
      // "Current" means running. Falling back to the most recent session made a finished
      // session look live, which is what put a stale resume card back on screen.
      expect(ctx.engine.getCurrentSession()).toBeNull();
    });

    it('ends the running session before starting another', () => {
      const first = ctx.engine.startSession(DEMO_COURSE_ID);
      const second = ctx.engine.startSession(DEMO_COURSE_ID);

      expect(second.session.id).not.toBe(first.session.id);
      expect(ctx.engine.getCurrentSession()?.session.id).toBe(second.session.id);

      /*
       * The observable form of "at most one session is active": ending the running one
       * leaves nothing current. Before this, the first session was still active
       * underneath, so ending the newest silently handed the app back to the one the
       * learner had already left.
       */
      ctx.engine.endSession({ sessionId: second.session.id, reason: 'user' });
      expect(ctx.engine.getCurrentSession()).toBeNull();
    });

    it('does not end the running session when the course is unknown', () => {
      const { session } = ctx.engine.startSession(DEMO_COURSE_ID);
      // A bad request must not cost the learner the session they are in.
      expect(() => ctx.engine.startSession('no-such-course')).toThrow();
      expect(ctx.engine.getCurrentSession()?.session.id).toBe(session.id);
    });

    it('returns null for the current session before anything starts', () => {
      expect(ctx.engine.getCurrentSession()).toBeNull();
    });
  });

  describe('event dispatch', () => {
    it('moves to FOCUSED when a task starts', () => {
      const { session } = ctx.engine.startSession(DEMO_COURSE_ID);
      const response = ctx.engine.dispatch({
        sessionId: session.id,
        type: 'TASK_STARTED',
        source: 'user',
        payload: { taskId: 'rbt-t1' },
      });
      expect(response.state).toBe('FOCUSED');
    });

    it('rejects an unknown session', () => {
      expect(() =>
        ctx.engine.dispatch({
          sessionId: 'missing',
          type: 'TASK_STARTED',
          source: 'user',
          payload: { taskId: 't' },
        }),
      ).toThrow(EngineError);
    });

    it('ignores a replayed event id (extension reconnect protection)', () => {
      const { session } = ctx.engine.startSession(DEMO_COURSE_ID);
      const request = {
        sessionId: session.id,
        type: 'TAB_LEFT' as const,
        source: 'extension' as const,
        payload: {},
        eventId: 'ext-event-1',
      };
      const first = ctx.engine.dispatch(request);
      ctx.clock.advance(60_000);
      const second = ctx.engine.dispatch(request);
      expect(first.state).toBe('DISTRACTED');
      expect(second.state).toBe('DISTRACTED');
      expect(second.decision).toBeNull();
      expect(ctx.engine.listEvents(session.id).filter((e) => e.type === 'TAB_LEFT')).toHaveLength(
        1,
      );
    });

    it('advances progress when tasks complete', () => {
      const { session } = ctx.engine.startSession(DEMO_COURSE_ID);
      for (const taskId of ['rbt-t1', 'rbt-t2']) {
        ctx.engine.dispatch({
          sessionId: session.id,
          type: 'TASK_STARTED',
          source: 'user',
          payload: { taskId },
        });
        ctx.engine.dispatch({
          sessionId: session.id,
          type: 'TASK_COMPLETED',
          source: 'user',
          payload: { taskId },
        });
      }
      expect(ctx.engine.getSessionProgress(session.id)).toMatchObject({
        completedTasks: 2,
        totalTasks: 5,
      });
    });
  });

  describe('interruption and resume', () => {
    it('creates a checkpoint and a resume card when the learner returns late', () => {
      const { session } = ctx.engine.startSession(DEMO_COURSE_ID);
      ctx.engine.dispatch({
        sessionId: session.id,
        type: 'TASK_STARTED',
        source: 'user',
        payload: { taskId: 'rbt-t1' },
      });
      ctx.engine.dispatch({
        sessionId: session.id,
        type: 'TASK_COMPLETED',
        source: 'user',
        payload: { taskId: 'rbt-t1' },
      });

      ctx.engine.simulate({ command: 'distraction', sessionId: session.id });
      ctx.clock.advance(30_000);
      const response = ctx.engine.simulate({ command: 'return', sessionId: session.id });

      expect(response.state).toBe('INTERRUPTED');
      expect(response.checkpoint).not.toBeNull();
      expect(response.resumeCard?.card.title.key).toBe('resume.title.task');
      expect(response.resumeCard?.card.completed).toEqual(['Recall the ordering invariant']);
    });

    /*
     * The simulator's own interruption is 30 seconds, which lands in the short tier — so before this
     * the long card could only be reached by waiting a day (#192). A test that needs a different gap
     * now says how long it was away, and nothing about the default changes.
     */
    it('keeps the demo interruption at 30 seconds when no duration is given', () => {
      const { session } = ctx.engine.startSession(DEMO_COURSE_ID);
      ctx.engine.dispatch({
        sessionId: session.id,
        type: 'TASK_STARTED',
        source: 'user',
        payload: { taskId: 'rbt-t1' },
      });
      ctx.engine.simulate({ command: 'distraction', sessionId: session.id });
      const response = ctx.engine.simulate({ command: 'return', sessionId: session.id });

      expect(response.resumeCard?.card.variant).toBe('short');
      expect(response.resumeCard?.card.refresher).toBeNull();
    });

    it('reports a chosen absence against the policy boundary (#192)', () => {
      const { session } = ctx.engine.startSession(DEMO_COURSE_ID);
      ctx.engine.dispatch({
        sessionId: session.id,
        type: 'TASK_STARTED',
        source: 'user',
        payload: { taskId: 'rbt-t1' },
      });
      ctx.engine.simulate({ command: 'distraction', sessionId: session.id });
      const response = ctx.engine.simulate({
        command: 'return',
        sessionId: session.id,
        // The boundary itself, not a number this test made up: being at it is the long tier.
        durationMs: DEFAULT_RESUME_POLICY_CONFIG.longThresholdMs,
      });

      expect(response.resumeCard?.card.variant).toBe('long');
      // The idea is c-bst's own summary — buildRescueGrounding('HINT', …)'s selection, not a sentence
      // this test wrote: rbt-t1's concept, quoted because it is quotable (#193, decision C).
      expect(response.resumeCard?.card.refresher).toEqual({
        key: 'resume.refresher.long',
        params: {
          idea: 'A BST keeps every left descendant smaller and every right descendant larger.',
        },
      });
    });

    it('marks the interruption on a time tick without any event', () => {
      const { session } = ctx.engine.startSession(DEMO_COURSE_ID);
      ctx.engine.dispatch({
        sessionId: session.id,
        type: 'TAB_LEFT',
        source: 'extension',
        payload: {},
      });
      ctx.clock.advance(25_000);
      const tick = ctx.engine.tick();
      expect(tick?.state).toBe('INTERRUPTED');
      expect(tick?.resumeCard).not.toBeNull();
    });

    it('does not tick when nothing changed', () => {
      const { session } = ctx.engine.startSession(DEMO_COURSE_ID);
      ctx.engine.dispatch({
        sessionId: session.id,
        type: 'TASK_STARTED',
        source: 'user',
        payload: { taskId: 'rbt-t1' },
      });
      expect(ctx.engine.tick()).toBeNull();
    });

    it('is idempotent: one checkpoint per interruption', () => {
      const { session } = ctx.engine.startSession(DEMO_COURSE_ID);
      ctx.engine.simulate({ command: 'distraction', sessionId: session.id });
      ctx.clock.advance(30_000);
      const first = ctx.engine.simulate({ command: 'return', sessionId: session.id });
      const second = ctx.engine.simulate({ command: 'return', sessionId: session.id });
      expect(second.checkpoint?.id).toBe(first.checkpoint?.id);
      expect(ctx.store.listCheckpoints(session.id)).toHaveLength(1);
    });

    it('records resume latency when the learner continues', () => {
      const { session } = ctx.engine.startSession(DEMO_COURSE_ID);
      ctx.engine.simulate({ command: 'distraction', sessionId: session.id });
      ctx.clock.advance(30_000);
      const response = ctx.engine.simulate({ command: 'return', sessionId: session.id });
      const checkpointId = response.checkpoint!.id;

      expect(ctx.engine.getResumeCard(session.id)).not.toBeNull();
      ctx.clock.advance(2_500);
      const decision = ctx.engine.acceptResume(checkpointId);

      expect(decision.state).toBe('RESUMING');
      expect(decision.timing.resumeLatencyMs).toBe(2_500);
      expect(decision.outcome).toMatchObject({
        action: 'RESUME',
        accepted: true,
        resumeLatencyMs: 2_500,
      });
    });

    it('clears the pending card after a decision', () => {
      const { session } = ctx.engine.startSession(DEMO_COURSE_ID);
      ctx.engine.simulate({ command: 'distraction', sessionId: session.id });
      ctx.clock.advance(30_000);
      const response = ctx.engine.simulate({ command: 'return', sessionId: session.id });
      ctx.engine.dismissResume(response.checkpoint!.id);
      expect(ctx.engine.getResumeCard(session.id)).toBeNull();
    });

    it('records a dismissed outcome without latency', () => {
      const { session } = ctx.engine.startSession(DEMO_COURSE_ID);
      ctx.engine.simulate({ command: 'distraction', sessionId: session.id });
      ctx.clock.advance(30_000);
      const response = ctx.engine.simulate({ command: 'return', sessionId: session.id });
      const decision = ctx.engine.dismissResume(response.checkpoint!.id);
      expect(decision.outcome).toMatchObject({
        accepted: false,
        dismissed: true,
        resumeLatencyMs: null,
      });
    });

    it('throws for an unknown checkpoint', () => {
      expect(() => ctx.engine.acceptResume('nope')).toThrow(EngineError);
    });

    it('creates a checkpoint on demand', () => {
      const { session } = ctx.engine.startSession(DEMO_COURSE_ID);
      const checkpoint = ctx.engine.createCheckpoint(session.id);
      expect(checkpoint.sessionId).toBe(session.id);
      expect(ctx.engine.getLatestCheckpoint(session.id)?.id).toBe(checkpoint.id);
    });
  });

  describe('intervention policy integration', () => {
    it('escalates to an example after two wrong answers', () => {
      const { session } = ctx.engine.startSession(DEMO_COURSE_ID);
      const response = ctx.engine.simulate({ command: 'confusion', sessionId: session.id });
      expect(response.state).toBe('CONFUSED');
      expect(response.decision?.action).toBe('EXAMPLE');
      expect(response.interventionId).toBeTruthy();
    });

    it('offers a break when the learner keeps asking for help', () => {
      const { session } = ctx.engine.startSession(DEMO_COURSE_ID);
      const response = ctx.engine.simulate({ command: 'overload', sessionId: session.id });
      expect(response.state).toBe('OVERLOADED');
      expect(response.decision?.action).toBe('BREAK');
    });

    it('stays silent while the learner is making progress', () => {
      const { session } = ctx.engine.startSession(DEMO_COURSE_ID);
      const response = ctx.engine.dispatch({
        sessionId: session.id,
        type: 'TASK_STARTED',
        source: 'user',
        payload: { taskId: 'rbt-t1' },
      });
      expect(response.decision?.action).toBe('NO_ACTION');
      expect(response.interventionId).toBeNull();
    });

    it('persists outcomes the app resolves', () => {
      const { session } = ctx.engine.startSession(DEMO_COURSE_ID);
      const response = ctx.engine.simulate({ command: 'overload', sessionId: session.id });
      const outcome = ctx.engine.resolveIntervention({
        interventionId: response.interventionId!,
        accepted: true,
        dismissed: false,
        taskCompleted: false,
      });
      expect(outcome?.action).toBe('BREAK');
      expect(ctx.engine.listOutcomes(session.id)).toHaveLength(1);
    });

    it('returns null when resolving an unknown intervention', () => {
      expect(
        ctx.engine.resolveIntervention({
          interventionId: 'nope',
          accepted: true,
          dismissed: false,
          taskCompleted: false,
        }),
      ).toBeNull();
    });
  });

  describe('dashboard', () => {
    it('is empty before the first session', () => {
      const summary = ctx.engine.getDashboard();
      expect(summary).toMatchObject({ sessionId: null, tasksCompleted: 0, interruptCount: 0 });
    });

    it('aggregates duration, tasks, interruptions and outcomes', () => {
      const { session } = ctx.engine.startSession(DEMO_COURSE_ID);
      ctx.engine.dispatch({
        sessionId: session.id,
        type: 'TASK_STARTED',
        source: 'user',
        payload: { taskId: 'rbt-t1' },
      });
      ctx.engine.dispatch({
        sessionId: session.id,
        type: 'TASK_COMPLETED',
        source: 'user',
        payload: { taskId: 'rbt-t1' },
      });

      ctx.engine.simulate({ command: 'distraction', sessionId: session.id });
      ctx.clock.advance(30_000);
      const response = ctx.engine.simulate({ command: 'return', sessionId: session.id });
      ctx.clock.advance(2_000);
      ctx.engine.acceptResume(response.checkpoint!.id);
      ctx.clock.advance(10_000);

      const summary = ctx.engine.getDashboard();
      expect(summary).toMatchObject({
        courseTitle: 'Red-black trees: the basics',
        tasksCompleted: 1,
        tasksTotal: 5,
        interruptCount: 1,
        averageResumeLatencyMs: 2_000,
      });
      const resumeRow = summary.interventionOutcomes.find((row) => row.action === 'RESUME');
      expect(resumeRow).toMatchObject({ total: 1, accepted: 1 });
    });
  });

  describe('simulator', () => {
    it('is available by default', () => {
      expect(ctx.engine.getSimulatorAvailability().enabled).toBe(true);
    });

    it('can be disabled for production builds', () => {
      const other = createTestEngine({ simulatorEnabled: false });
      try {
        expect(other.engine.getSimulatorAvailability().enabled).toBe(false);
        const { session } = other.engine.startSession(DEMO_COURSE_ID);
        expect(() =>
          other.engine.simulate({ command: 'distraction', sessionId: session.id }),
        ).toThrow(EngineError);
      } finally {
        other.close();
      }
    });

    it('records successes', () => {
      const { session } = ctx.engine.startSession(DEMO_COURSE_ID);
      const response = ctx.engine.simulate({ command: 'success', sessionId: session.id });
      expect(response.event.type).toBe('QUIZ_CORRECT');
    });
  });

  describe('degraded mode (no network, no key)', () => {
    it('returns numeric-only runtime budget inspection data through optional enrichment', async () => {
      const result = await ctx.engine.enrich('中', '😀');
      expect(result.budget).toMatchObject({
        contextBudget: 16384,
        tokenBudget: 4096,
        callerMaxTokens: 256,
        effectiveMaxTokens: 256,
        inputCharacters: 3,
        characterUnit: 'utf16-code-units',
      });
      expect(result.budget.usage).toBeUndefined();
      expect(JSON.stringify(result.budget)).not.toContain('中');
    });
    it('rejects oversized optional enrichment rather than silently clipping its question', async () => {
      await expect(ctx.engine.enrich('q'.repeat(16385))).rejects.toMatchObject({
        code: 'context-budget-exceeded',
      });
      expect(ctx.engine.providerInfo().degraded).toBe(false);
    });
    it('works end to end with the mock provider', async () => {
      const result = await ctx.engine.enrich('Explain rotations briefly.');
      expect(result.degraded).toBe(false);
      expect(result.providerId).toBe('mock');
      expect(result.text.length).toBeGreaterThan(0);
    });

    it('degrades gracefully when the real provider fails', async () => {
      const failing = createTestEngine({
        providers: { primary: failingProvider(), fallback: ctx.providers.fallback },
      });
      try {
        const result = await failing.engine.enrich('Explain rotations briefly.');
        expect(result.degraded).toBe(true);
        expect(result.failure?.reason).toBe('offline');
        expect(result.text.length).toBeGreaterThan(0);
      } finally {
        failing.close();
      }
    });

    it('keeps the golden path running when the provider is unreachable', async () => {
      const failing = createTestEngine({
        providers: { primary: failingProvider(), fallback: ctx.providers.fallback },
      });
      try {
        const { session } = failing.engine.startSession(DEMO_COURSE_ID);
        await failing.engine.enrich('anything');
        failing.engine.simulate({ command: 'distraction', sessionId: session.id });
        failing.clock.advance(30_000);
        const response = failing.engine.simulate({ command: 'return', sessionId: session.id });
        expect(response.state).toBe('INTERRUPTED');
        expect(response.resumeCard).not.toBeNull();
      } finally {
        failing.close();
      }
    });

    it('reports provider metadata', () => {
      expect(ctx.engine.providerInfo()).toMatchObject({ id: 'mock', offline: true });
    });
  });

  describe('configuration', () => {
    it('exposes the resolved thresholds', () => {
      const snapshot = ctx.engine.configSnapshot();
      expect(snapshot.state.tabLeftThresholdMs).toBeGreaterThan(0);
      expect(snapshot.policy.cooldownMs).toBeGreaterThan(0);
    });

    it('applies custom thresholds', () => {
      const custom = createTestEngine({ stateConfig: { tabLeftThresholdMs: 1_000 } });
      try {
        const { session } = custom.engine.startSession(DEMO_COURSE_ID);
        custom.engine.dispatch({
          sessionId: session.id,
          type: 'TAB_LEFT',
          source: 'extension',
          payload: {},
        });
        custom.clock.advance(1_500);
        expect(custom.engine.tick()?.state).toBe('INTERRUPTED');
      } finally {
        custom.close();
      }
    });
  });

  describe('the tutor', () => {
    /**
     * A provider that answers from a script, and remembers what it was asked.
     *
     * `prompts` is the point of it: the transcript is invisible from outside the engine by design, so
     * the only way to assert that the last exchange was carried into the next prompt is to look at what
     * the second call actually received.
     */
    function scriptedProvider(
      replies: readonly string[],
      options: { offline?: boolean } = {},
    ): AIProvider & { readonly prompts: string[]; readonly systems: string[] } {
      const prompts: string[] = [];
      const systems: string[] = [];
      let index = 0;
      return {
        id: 'scripted',
        model: 'scripted-1',
        offline: options.offline ?? false,
        prompts,
        systems,
        complete: async (request) => {
          prompts.push(request.prompt);
          systems.push(request.system ?? '');
          const text = replies[Math.min(index, replies.length - 1)] ?? '';
          index += 1;
          return { text, providerId: 'scripted', model: 'scripted-1', latencyMs: 1 };
        },
      };
    }

    /** The engine with a scripted provider, and the session to ask about. */
    function withProvider(replies: readonly string[], offline = false) {
      const provider = scriptedProvider(replies, { offline });
      const scripted = createTestEngine({ providers: createProviderSelection(provider) });
      const { session } = scripted.engine.startSession(DEMO_COURSE_ID);
      return { scripted, provider, sessionId: session.id };
    }

    it('asks for the answer in the interface language, and follows the learner changing it', async () => {
      const { scripted, provider, sessionId } = withProvider([
        '[hint]\nWrite the invariant down.',
        '[hint]\n写下不变式。',
      ]);
      try {
        await scripted.engine.askTutor({ sessionId, mode: 'HINT', question: 'why?' });
        expect(provider.systems[0]).toContain('English');
        scripted.engine.setLocale('zh');
        await scripted.engine.askTutor({ sessionId, mode: 'HINT', question: 'why?' });
        expect(provider.systems[1]).toContain('Simplified Chinese');
      } finally {
        scripted.close();
      }
    });

    it('does not call an offline provider, and says so rather than paying for two calls with no answer', async () => {
      const { scripted, provider, sessionId } = withProvider(['[hint]\nunused'], true);
      try {
        const answer = await scripted.engine.askTutor({
          sessionId,
          mode: 'HINT',
          question: 'why does the colour change?',
        });

        // The offline mock's output is documented never to parse, so a call here is a rejection and then
        // a retry: two calls, no answer, on every question of the golden path.
        expect(provider.prompts).toEqual([]);
        expect(answer.outcome.status).toBe('unavailable');
        if (answer.outcome.status !== 'unavailable') return;
        expect(answer.outcome.reason).toBe('no-model');
        // The prompt was built and nothing left the process, so the account says nothing was sent while
        // still carrying what the prompt would have left out.
        expect(answer.context.sent).toEqual({
          turns: 0,
          inputCharacters: 0,
          excerptCharacters: 0,
        });
        expect(answer.outcome.fallback.reason).toBe('no-model');
        // The excerpt is the object rather than a nullable source, so "no section" is an empty excerpt
        // with a heading of `null` rather than a second absent value for the screen to branch on.
        expect(answer.outcome.fallback.excerpt).toEqual({
          materialId: null,
          title: null,
          heading: null,
          text: '',
          truncated: false,
        });
      } finally {
        scripted.close();
      }
    });

    it('refuses an empty question as "nothing to ask", without calling the provider', async () => {
      const { scripted, provider, sessionId } = withProvider(['[hint]\nunused']);
      try {
        const answer = await scripted.engine.askTutor({
          sessionId,
          mode: 'HINT',
          question: '   ',
        });

        expect(provider.prompts).toEqual([]);
        expect(answer.outcome.status).toBe('unavailable');
        if (answer.outcome.status !== 'unavailable') return;
        // Not `no-model`: the provider is online and would have answered. A learner whose message was
        // empty is told about their message.
        expect(answer.outcome.reason).toBe('no-question');
        expect(answer.outcome.fallback.reason).toBe('no-question');
      } finally {
        scripted.close();
      }
    });

    it('carries the exchange into the next prompt, which is the whole point of the transcript', async () => {
      const { scripted, provider, sessionId } = withProvider([
        '[hint]\nLook at the parent pointer first.',
        '[hint]\nNow check whether the node is red.',
      ]);
      try {
        const first = await scripted.engine.askTutor({
          sessionId,
          mode: 'HINT',
          question: 'why does the colour change?',
        });
        expect(first.outcome.status).toBe('answered');
        expect(provider.prompts[0]).not.toContain('[hint]');

        const second = await scripted.engine.askTutor({
          sessionId,
          mode: 'HINT',
          question: 'and then?',
        });
        expect(second.outcome.status).toBe('answered');

        const secondPrompt = provider.prompts[1] ?? '';
        expect(secondPrompt).toContain('why does the colour change?');
        expect(secondPrompt).toContain('[hint]');
        expect(secondPrompt).toContain('Look at the parent pointer first.');
        expect(secondPrompt).toContain('and then?');
        expect(second.context.sent.turns).toBe(2);
      } finally {
        scripted.close();
      }
    });

    it('asks once more when the format was wrong, and shows the model the answer it is redoing', async () => {
      const { scripted, provider, sessionId } = withProvider([
        'Sure! The parent pointer is set to the grandparent.',
        '[hint]\nLook at what happens to the node that was moved.',
      ]);
      try {
        const answer = await scripted.engine.askTutor({
          sessionId,
          mode: 'HINT',
          question: 'why is the node red?',
        });

        expect(provider.prompts).toHaveLength(2);
        expect(provider.prompts[1]).toContain('Your answer had no labelled blocks at all.');
        expect(provider.prompts[1]).toContain(
          'Sure! The parent pointer is set to the grandparent.',
        );
        expect(answer.outcome.status).toBe('answered');

        /*
         * Composing a retry from the whole prompt carries the builder's `[question]` block *and* the
         * complaint's, so the question is sent twice — the defect that made the retry unaffordable. Counted
         * on the **question text** rather than on the label, so the assertion measures the duplication itself
         * and not the complaint's format; here it is the only assertion that can see it, because the
         * duplicate fits at this size while the long-question fixture trips the ceiling and stops at one
         * call. Verified by putting the bug back, where this reports 2.
         */
        const asked = 'why is the node red?';
        expect(provider.prompts[1]?.split(asked)).toHaveLength(2);
      } finally {
        scripted.close();
      }
    });

    it('asks exactly once, and stops, when the second answer is wrong too', async () => {
      const { scripted, provider, sessionId } = withProvider([
        'prose one',
        'prose two',
        'prose three',
      ]);
      try {
        const answer = await scripted.engine.askTutor({
          sessionId,
          mode: 'HINT',
          question: 'why?',
        });

        // Two, not three: the retry budget is one, and nothing here counts — `isRetryable` is a
        // predicate, so the second call is the caller's decision and this is where it is made.
        expect(provider.prompts).toHaveLength(2);
        expect(answer.outcome.status).toBe('rejected');
        if (answer.outcome.status !== 'rejected') return;
        expect(answer.outcome.reason).toBe('unparseable');
        expect(answer.outcome.provider).toEqual({
          id: 'scripted',
          model: 'scripted-1',
          degraded: false,
          failure: null,
        });
      } finally {
        scripted.close();
      }
    });

    it('does not ask again about a confirmation that quotes nothing the learner wrote', async () => {
      const { scripted, provider, sessionId } = withProvider([
        '[confirmed]\nYou are right about that.\n\n[question]\nWhat happens next?',
        '[hint]\nabc',
      ]);
      try {
        const answer = await scripted.engine.askTutor({
          sessionId,
          mode: 'CHECK_MY_ANSWER',
          question: 'Is my answer right?',
        });

        // One call. Retrying a grounding failure teaches a model to satisfy the checker, which is the
        // reason `isRetryable` excludes this reason rather than including every rejection.
        expect(provider.prompts).toHaveLength(1);
        expect(answer.outcome.status).toBe('rejected');
        if (answer.outcome.status !== 'rejected') return;
        expect(answer.outcome.reason).toBe('unquoted-confirmation');
        expect(answer.outcome.fallback.reason).toBe('unquoted-confirmation');
      } finally {
        scripted.close();
      }
    });

    it('does not put a refused answer in the transcript', async () => {
      const { scripted, provider, sessionId } = withProvider([
        'prose, which is refused',
        '[hint]\nA real hint.',
      ]);
      try {
        await scripted.engine.askTutor({ sessionId, mode: 'HINT', question: 'first?' });
        await scripted.engine.askTutor({ sessionId, mode: 'HINT', question: 'second?' });

        // The third prompt carries the first question and its answer, and not the prose that was shown
        // to nobody — with a tutor role on it, it would read as the tutor having said it.
        const third = provider.prompts[2] ?? '';
        expect(third).not.toContain('prose, which is refused');
        expect(third).toContain('A real hint.');
      } finally {
        scripted.close();
      }
    });

    it('reports a provider that failed, with degraded set', async () => {
      const provider = failingProvider();
      const failing = createTestEngine({ providers: createProviderSelection(provider) });
      try {
        const { session } = failing.engine.startSession(DEMO_COURSE_ID);
        const answer = await failing.engine.askTutor({
          sessionId: session.id,
          mode: 'HINT',
          question: 'why?',
        });

        expect(answer.outcome.status).toBe('unavailable');
        if (answer.outcome.status !== 'unavailable') return;
        expect(answer.outcome.reason).toBe('provider-failed');
        expect(answer.outcome.provider.degraded).toBe(true);
        expect(answer.outcome.provider.failure?.providerId).toBe('deepseek');
        /*
         * Exactly what was handed over, system prompt included. Not zero: the provider was **called** and
         * failed, and `sent` is what the inspector reads to watch a prompt grow — zeroing it here hides the
         * growth in the one case where the prompt was built, handed over, and answered by nobody. Zero is
         * reserved for the offline gate, which sends nothing at all.
         *
         * Asserted as an equality against the request the provider actually received, because `> 0` accepts
         * the system prompt being left out of the sum, and a sum of the wrong things is the failure this
         * change was made to fix.
         */
        const [call] = provider.requests;
        expect(answer.context.sent.inputCharacters).toBe(
          (call?.system?.length ?? 0) + (call?.prompt.length ?? 0),
        );
      } finally {
        failing.close();
      }
    });

    it('reports both calls when the retry is the one that fails', async () => {
      /*
       * The second call is the one that can fail on a path where the first succeeded, and it is the path
       * the summed `sent` exists for: a prompt was sent, an answer came back, a second prompt was sent, and
       * nobody answered it. Reporting zero there is the lie this test would catch; reporting only the first
       * call is the other one.
       */
      let calls = 0;
      const prompts: string[] = [];
      const systems: string[] = [];
      const provider: AIProvider = {
        id: 'scripted',
        model: 'scripted-1',
        offline: false,
        complete: async (request) => {
          prompts.push(request.prompt);
          systems.push(request.system ?? '');
          calls += 1;
          /*
           * Terminal on purpose: a transient reason would now be retried by the runtime's bounded
           * policy before the tutor saw any failure, which is a different scenario from the one this
           * test pins — the tutor's own retry being the call that fails.
           */
          if (calls === 2)
            throw new ProviderError('bad-response', 'scripted', 'the retry failed terminally');
          return {
            text: 'prose, which is refused',
            providerId: 'scripted',
            model: 'scripted-1',
            latencyMs: 1,
          };
        },
      };
      const scripted = createTestEngine({ providers: createProviderSelection(provider) });
      try {
        const { session } = scripted.engine.startSession(DEMO_COURSE_ID);
        const answer = await scripted.engine.askTutor({
          sessionId: session.id,
          mode: 'HINT',
          question: 'why?',
        });

        expect(prompts).toHaveLength(2);
        expect(answer.outcome.status).toBe('unavailable');
        if (answer.outcome.status !== 'unavailable') return;
        expect(answer.outcome.reason).toBe('provider-failed');
        // Both calls, each with its own system prompt, as an equality against what the provider received.
        // A zero report and a first-call-only report both fail it.
        expect(answer.context.sent.inputCharacters).toBe(
          (systems[0]?.length ?? 0) +
            (prompts[0]?.length ?? 0) +
            (systems[1]?.length ?? 0) +
            (prompts[1]?.length ?? 0),
        );
      } finally {
        scripted.close();
      }
    });

    it('emits no learning event, so using the tutor cannot trigger the overload rule', async () => {
      const { scripted, sessionId } = withProvider(['[hint]\nTry the parent pointer.']);
      try {
        const before = scripted.engine.listEvents(sessionId).length;
        const stateBefore = scripted.engine.getCurrentSession()?.session.state;
        for (let index = 0; index < 4; index += 1) {
          await scripted.engine.askTutor({ sessionId, mode: 'HINT', question: `q${index}` });
        }
        expect(scripted.engine.listEvents(sessionId)).toHaveLength(before);
        // Four asks in a row leave the state exactly where they found it: four `HELP_REQUESTED` events
        // would have moved it to OVERLOADED and made the feature punish the learner for using it.
        expect(scripted.engine.getCurrentSession()?.session.state).toBe(stateBefore);
      } finally {
        scripted.close();
      }
    });

    it('clips a long part and reports it with the answer, not beside it', async () => {
      const { scripted, sessionId } = withProvider([`[hint]\n${'h'.repeat(700)}`]);
      try {
        const answer = await scripted.engine.askTutor({
          sessionId,
          mode: 'HINT',
          question: 'why?',
        });

        expect(answer.outcome.status).toBe('answered');
        if (answer.outcome.status !== 'answered') return;
        expect(answer.outcome.reply.parts[0]?.text).toHaveLength(TUTOR_LIMITS.partCharacters);
        // In the reply, because that is what the renderer has: a caller given the omissions beside the
        // reply has nowhere to put them that the screen can reach.
        expect(
          answer.outcome.reply.omissions.some((entry) =>
            entry.detail.includes('longer than is shown'),
          ),
        ).toBe(true);
      } finally {
        scripted.close();
      }
    });

    it('asks again after a long question, because the retry does not carry the question twice', async () => {
      /*
       * The regression for the retry's composition. Composing `prompt + answer + complaint` put the
       * `[question]` block in twice — the prompt ends with it and the complaint restates it — and at a
       * 2,000-character question the prompt is near the ceiling on its own, so the duplicate tipped the
       * composition over and the retry was refused. The repair was then available only to learners who wrote
       * *short* questions, which is the opposite of who needs it.
       */
      const { scripted, provider, sessionId } = withProvider([
        'prose, which is refused',
        '[hint]\nA real hint.',
      ]);
      try {
        const answer = await scripted.engine.askTutor({
          sessionId,
          mode: 'HINT',
          question: 'q'.repeat(TUTOR_LIMITS.questionCharacters),
        });

        expect(provider.prompts).toHaveLength(2);
        expect(answer.outcome.status).toBe('answered');

        const retryPrompt = provider.prompts[1] ?? '';
        // The question is still there, from the complaint. That it is there *exactly once* is asserted in
        // the short-question retry test instead of here, for a reason that is about reach rather than about
        // strength: in this fixture the duplicate tips the composition over the ceiling, so the run stops at
        // one call and the prompt count above fails first, and a text count here would not be reached.
        expect(retryPrompt).toContain('q'.repeat(50));
      } finally {
        scripted.close();
      }
    });

    it('asks again one exchange short of the band, so the retry test can fail from both sides', async () => {
      /*
       * The positive control for the test below. Same shape with two fill-ups instead of three, and the same
       * modes: the probe's fill-ups were `HINT` and its measured call was `CHECK_MY_ANSWER`, which is what
       * both tests do. Measured, that leaves a preamble of 1,818 rather than 2,646, so the composition fits
       * and both calls are made. Without this the refusal test could only ever fail by refusing, and the
       * regression worth a loud signal is the other direction — the retry quietly becoming unaffordable for
       * ordinary questions.
       */
      const { scripted, provider, sessionId } = withProvider([
        `[hint]\n${'h'.repeat(700)}`,
        `[hint]\n${'h'.repeat(700)}`,
        'x'.repeat(700),
      ]);
      try {
        for (let index = 0; index < 2; index += 1) {
          await scripted.engine.askTutor({ sessionId, mode: 'HINT', question: 'q'.repeat(200) });
        }
        const before = provider.prompts.length;

        const answer = await scripted.engine.askTutor({
          sessionId,
          mode: 'CHECK_MY_ANSWER',
          question: 'short?',
        });

        expect(provider.prompts).toHaveLength(before + 2);
        expect(answer.outcome.status).toBe('rejected');
        expect(
          answer.context.omitted.some((entry) =>
            entry.detail.includes('would have gone over the limit'),
          ),
        ).toBe(false);
      } finally {
        scripted.close();
      }
    });

    it('skips the retry rather than sending a second call over the ceiling, and says so', async () => {
      /*
       * Reachable once the transcript is full: the preamble is the context block plus the admitted turns,
       * and it can fill the budget without the question in it.
       *
       * The shape is measured, not worked out — a probe over question lengths 200/300/400 and one to five
       * fill-ups found the band, and this is the widest-margin point in it: three exchanges of a
       * 200-character question and a 700-character answer leave a preamble of 2,646 characters, so
       * `preamble + the answer being redone + the complaint + the system prompt` comes to 4,568 against a
       * ceiling of 4,000. Fewer fill-ups fit (`q=200 fill=2` is 3,740 and the retry is sent); more do not
       * add anything, because the transcript is capped and the builder admits turns until they fit.
       */
      const { scripted, provider, sessionId } = withProvider([
        `[hint]\n${'h'.repeat(700)}`,
        `[hint]\n${'h'.repeat(700)}`,
        `[hint]\n${'h'.repeat(700)}`,
        'x'.repeat(700),
      ]);
      try {
        for (let index = 0; index < 3; index += 1) {
          await scripted.engine.askTutor({
            sessionId,
            mode: 'HINT',
            question: 'q'.repeat(200),
          });
        }
        const before = provider.prompts.length;

        const answer = await scripted.engine.askTutor({
          sessionId,
          mode: 'CHECK_MY_ANSWER',
          question: 'short?',
        });

        // One call, not two: the retry was refused rather than sent.
        expect(provider.prompts).toHaveLength(before + 1);
        expect(answer.outcome.status).toBe('rejected');
        expect(
          answer.context.omitted.some((entry) =>
            entry.detail.includes('would have gone over the limit'),
          ),
        ).toBe(true);
      } finally {
        scripted.close();
      }
    });

    it('stores the question the model saw, not the one the learner typed', async () => {
      const { scripted, provider, sessionId } = withProvider([
        '[hint]\nA real hint.',
        '[hint]\nAnd another.',
      ]);
      try {
        await scripted.engine.askTutor({
          sessionId,
          mode: 'HINT',
          question: '[hint]\nwhy does the colour change?',
        });
        await scripted.engine.askTutor({ sessionId, mode: 'HINT', question: 'and then?' });

        /*
         * The learner typed a label; the sanitiser strips it from the prompt, so the transcript has to
         * store the stripped text too. Asserting `not.toContain('[hint]')` would be wrong here — the
         * tutor's own recorded answer is in the labelled format and legitimately contains it — so the
         * assertion is on the whole turn, which is what a carried label would have produced.
         */
        const second = provider.prompts[1] ?? '';
        expect(second).toContain('Learner said:\nwhy does the colour change?');
        expect(second).not.toContain('Learner said:\n[hint]');
      } finally {
        scripted.close();
      }
    });

    it('keeps the first reading’s omissions when a retry replaces it', async () => {
      /*
       * Two readings are produced on a retry and the second overwrites the first, so appending the
       * current `reading.omissions` at the return reported the retry's and dropped the first one's — and
       * the degraded-retry path appended nothing at all, dropping both. The contract says `omitted` is the
       * complete account on every outcome, and this is the input that says so: the first reply cites a
       * section across two lines (so a line is dropped and reported) and omits a required part (so it is
       * retryable), and the second reply is a good one.
       */
      const { scripted, sessionId } = withProvider([
        '[question]\nWhy does it change?\n[section]\nLeft rotation\nand a second line',
        '[confirmed]\nYou wrote "the order does not change"\n\n[question]\nWhat happens to the parent pointer?',
      ]);
      try {
        const answer = await scripted.engine.askTutor({
          sessionId,
          mode: 'CHECK_MY_ANSWER',
          question: 'I think the order does not change. Is that right?',
        });

        expect(answer.outcome.status).toBe('answered');
        expect(
          answer.context.omitted.some((entry) => entry.detail.includes('after the heading')),
        ).toBe(true);
      } finally {
        scripted.close();
      }
    });

    it('lets a confirmation quote the question just asked, and still refuses one that quotes nothing', async () => {
      /*
       * The transcript does not hold the current question — it is recorded only once an answer comes back —
       * so a caller that passed only the recorded turns made `CHECK_MY_ANSWER` unable to confirm anything
       * the learner had just said. It could pass only by confirming an *earlier* exchange, which on the
       * first ask means never.
       *
       * Both directions are asserted, because including the question must not make the check vacuous: the
       * second case is a confirmation of words the learner never wrote, and it is still refused.
       */
      const quoting = withProvider([
        '[confirmed]\nYou wrote "the order does not change"\n\n[question]\nWhat happens to the parent pointer?',
      ]);
      try {
        const answer = await quoting.scripted.engine.askTutor({
          sessionId: quoting.sessionId,
          mode: 'CHECK_MY_ANSWER',
          question: 'I think the order does not change. Is that right?',
        });

        expect(quoting.provider.prompts).toHaveLength(1);
        expect(answer.outcome.status).toBe('answered');
      } finally {
        quoting.scripted.close();
      }

      const fabricating = withProvider([
        '[confirmed]\nYou wrote "rotations preserve the in-order sequence"\n\n[question]\nWhat happens next?',
      ]);
      try {
        const answer = await fabricating.scripted.engine.askTutor({
          sessionId: fabricating.sessionId,
          mode: 'CHECK_MY_ANSWER',
          question: 'I think the order does not change. Is that right?',
        });

        expect(answer.outcome.status).toBe('rejected');
        if (answer.outcome.status !== 'rejected') return;
        expect(answer.outcome.reason).toBe('unquoted-confirmation');
      } finally {
        fabricating.scripted.close();
      }
    });

    it('refuses a session that has ended, and one that never existed', async () => {
      const { scripted, sessionId } = withProvider(['[hint]\nx']);
      try {
        scripted.engine.endSession({ sessionId, reason: 'user' });

        await expect(
          scripted.engine.askTutor({ sessionId, mode: 'HINT', question: 'why?' }),
        ).rejects.toMatchObject({ code: 'session-ended' });
        await expect(
          scripted.engine.askTutor({ sessionId: 'nope', mode: 'HINT', question: 'why?' }),
        ).rejects.toMatchObject({ code: 'session-not-found' });
      } finally {
        scripted.close();
      }
    });

    it('starts the next session with no conversation in it', async () => {
      const { scripted, provider, sessionId } = withProvider([
        '[hint]\nA real hint.',
        '[hint]\nAnother.',
      ]);
      try {
        await scripted.engine.askTutor({ sessionId, mode: 'HINT', question: 'first?' });
        scripted.engine.endSession({ sessionId, reason: 'user' });

        const next = scripted.engine.startSession(DEMO_COURSE_ID).session;
        await scripted.engine.askTutor({ sessionId: next.id, mode: 'HINT', question: 'second?' });

        const nextPrompt = provider.prompts[1] ?? '';
        expect(nextPrompt).not.toContain('A real hint.');
        expect(nextPrompt).not.toContain('first?');
        expect(nextPrompt).toContain('second?');
      } finally {
        scripted.close();
      }
    });

    it('never writes the learner question into the store', async () => {
      const { scripted, provider, sessionId } = withProvider(['[hint]\nA real hint.']);
      try {
        const question = 'SECRET_LEARNER_QUESTION_NOT_IN_DB';
        await scripted.engine.askTutor({ sessionId, mode: 'HINT', question });

        // The prompt really carried the question, so the assertion below is not vacuous.
        expect(provider.prompts[provider.prompts.length - 1]).toContain(question);

        // The session's event log must not contain it: a prompt is held in memory only, never stored.
        // (Only the event log is checked here; no other store table is dumped.)
        const events = JSON.stringify(scripted.store.listEvents(sessionId));
        expect(events).not.toContain(question);
      } finally {
        scripted.close();
      }
    });
  });

  describe('structural proposal envelope', () => {
    it('announces a proposal left for the learner, with the proposal in its payload (#209)', () => {
      const { session } = ctx.engine.startSession(DEMO_COURSE_ID);
      const proposed = ctx.engine.proposeStructuralChange({
        sessionId: session.id,
        kind: 'structural-write',
        payload: { op: 'demo' },
        createdBy: 'engine-test',
        idempotencyKey: 'engine-key-proposed',
      });

      expect(proposed.proposal).not.toBeNull();
      expect(proposed.event).not.toBeNull();
      expect(proposed.event!.type).toBe('AGENT_PROPOSAL_PROPOSED');
      expect(proposed.event!.payload.proposal.id).toBe(proposed.proposal!.id);
      expect(proposed.event!.sessionId).toBe(session.id);

      // The event is stored, not only pushed: the log is where the asking is kept.
      const stored = ctx.engine
        .listEvents(session.id)
        .find((event) => event.type === 'AGENT_PROPOSAL_PROPOSED');
      expect(stored?.id).toBe(proposed.event!.id);
      expect(stored?.payload).toEqual({ proposal: proposed.proposal });
    });

    it('propose → confirm → execute is the only structural write path', () => {
      const { session } = ctx.engine.startSession(DEMO_COURSE_ID);
      const { proposal } = ctx.engine.proposeStructuralChange({
        sessionId: session.id,
        kind: 'structural-write',
        payload: { op: 'demo' },
        createdBy: 'engine-test',
        idempotencyKey: 'engine-key-1',
      });
      expect(proposal).not.toBeNull();

      const confirmed = ctx.engine.confirmProposal({
        proposalId: proposal!.id,
        sessionId: session.id,
        expectedHash: proposal!.proposalHash,
      });
      expect(confirmed.ok).toBe(true);

      const first = ctx.engine.executeProposal({
        proposalId: proposal!.id,
        sessionId: session.id,
        idempotencyKey: proposal!.idempotencyKey,
      });
      const second = ctx.engine.executeProposal({
        proposalId: proposal!.id,
        sessionId: session.id,
        idempotencyKey: proposal!.idempotencyKey,
      });

      expect(first).toMatchObject({ ok: true, status: 'executed' });
      expect(second).toMatchObject({ ok: true, status: 'already-executed' });
      if (first.ok && second.ok) expect(second.eventId).toBe(first.eventId);
    });
  });
});

describe('TASKS_REORDERED (#23)', () => {
  let ctx: TestEngine;

  beforeEach(() => {
    ctx = createTestEngine();
  });

  afterEach(() => {
    ctx.close();
  });

  /** The learner's order, using ids the demo course really has. */
  const order = ['rbt-t5', 'rbt-t2', 'rbt-t4'];

  function reorderIn(sessionId: string): void {
    ctx.engine.dispatch({
      sessionId,
      type: 'TASKS_REORDERED',
      source: 'user',
      payload: { order },
    });
  }

  it('reports the order on the running session', () => {
    const { session } = ctx.engine.startSession(DEMO_COURSE_ID);
    reorderIn(session.id);
    expect(ctx.engine.getCurrentSession()?.session.taskOrder).toEqual(order);
  });

  it('leaves the task in progress alone', () => {
    // The acceptance criterion, at the layer that can actually break it: moving a row must not start a
    // task, and it must not disturb the one already running.
    const { session } = ctx.engine.startSession(DEMO_COURSE_ID);
    ctx.engine.dispatch({
      sessionId: session.id,
      type: 'TASK_STARTED',
      source: 'user',
      payload: { taskId: 'rbt-t1' },
    });

    reorderIn(session.id);

    expect(ctx.engine.getCurrentSession()?.session.currentTaskId).toBe('rbt-t1');
    expect(ctx.engine.getCurrentSession()?.session.state).toBe('FOCUSED');
  });

  it('is on the session row, so a reload finds it', () => {
    const { session } = ctx.engine.startSession(DEMO_COURSE_ID);
    reorderIn(session.id);

    /*
     * A second engine over the same store, which is what "the renderer holds no durable state" has to
     * mean: nothing of the first engine is carried over except what reached a table. If the order lived
     * only in the engine, this reads an empty order and the test says so.
     */
    let counter = 0;
    const reloaded = new FocusLoopEngine({
      store: ctx.store,
      providers: ctx.providers,
      clock: () => ctx.clock.now(),
      idFactory: () => `reload-${(counter += 1)}`,
    });
    reloaded.initialize();

    expect(reloaded.getCurrentSession()?.session.taskOrder).toEqual(order);
  });

  it('is in the session history as something the learner did', () => {
    const { session } = ctx.engine.startSession(DEMO_COURSE_ID);
    reorderIn(session.id);
    expect(ctx.engine.listEvents(session.id).map((event) => event.type)).toContain(
      'TASKS_REORDERED',
    );
  });

  it('does not carry over into the next session', () => {
    const first = ctx.engine.startSession(DEMO_COURSE_ID).session;
    reorderIn(first.id);

    const second = ctx.engine.startSession(DEMO_COURSE_ID).session;
    expect(second.taskOrder).toEqual([]);
  });
});
