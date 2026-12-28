import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  Course,
  LearnerPreference,
  Intervention,
  InterventionOutcome,
  LearningCheckpoint,
  LearningEvent,
  MaterialDocument,
  ToolCall,
} from '@focusloop/shared-types';
import { createInitialState } from '@focusloop/learning-state';
import { RowParseError } from './row';
import { openDatabase, type SqlDatabase } from './sqlite-database';
import { FocusLoopStore } from './store';

const T0 = '2026-01-01T00:00:00.000Z';

function courseFixture(): Course {
  return {
    id: 'course-1',
    title: 'Red-black trees',
    description: 'Balanced trees from first principles',
    concepts: [
      {
        id: 'c1',
        title: 'BST recap',
        summary: 'Ordering invariant',
        order: 0,
        keyPoints: ['left < node', 'right > node'],
      },
      {
        id: 'c2',
        title: 'Colour invariant',
        summary: 'Red nodes have black children',
        order: 1,
        keyPoints: ['no red-red'],
      },
    ],
    microTasks: [
      {
        id: 't1',
        courseId: 'course-1',
        conceptId: 'c1',
        title: 'Recall the invariant',
        instructions: 'Write it from memory.',
        kind: 'read',
        estimatedMinutes: 3,
        order: 0,
      },
      {
        id: 't2',
        courseId: 'course-1',
        conceptId: 'c2',
        title: 'Check a tree',
        instructions: 'Is this tree valid?',
        kind: 'quiz',
        estimatedMinutes: 5,
        order: 1,
      },
    ],
    quizzes: [
      {
        id: 'q1',
        taskId: 't2',
        conceptId: 'c2',
        question: 'Can a red node have a red child?',
        options: ['Yes', 'No'],
        answerIndex: 1,
        explanation: 'That would break the red-black invariant.',
      },
    ],
  };
}

function materialFixture(hash = 'hash-1'): MaterialDocument {
  return {
    id: `material-${hash}`,
    title: 'Imported notes',
    format: 'markdown',
    source: 'imported',
    contentHash: hash,
    sections: [{ id: 's1', heading: 'Intro', body: 'Body', order: 0, depth: 1 }],
    warnings: [],
    importedAt: T0,
  };
}

function eventFixture(id: string, at: string): LearningEvent {
  return {
    id,
    sessionId: 'session-1',
    at,
    type: 'TASK_STARTED',
    source: 'user',
    payload: { taskId: 't1' },
  };
}

describe('FocusLoopStore', () => {
  let db: SqlDatabase;
  let store: FocusLoopStore;

  beforeEach(() => {
    db = openDatabase(':memory:');
    store = new FocusLoopStore(db);
    store.initialize();
  });

  afterEach(() => {
    store.close();
  });

  it('applies migrations once and is idempotent', () => {
    const first = store.initialize();
    const second = store.initialize();
    expect(first).toEqual([]);
    expect(second).toEqual([]);
  });

  describe('courses', () => {
    it('round-trips a course with its concepts, tasks and quizzes', () => {
      store.saveCourse(courseFixture());
      const loaded = store.getCourse('course-1');
      expect(loaded).toEqual(courseFixture());
    });

    it('returns null for an unknown course', () => {
      expect(store.getCourse('nope')).toBeNull();
    });

    it('replaces child rows instead of duplicating them on re-save', () => {
      store.saveCourse(courseFixture());
      store.saveCourse(courseFixture());
      const loaded = store.getCourse('course-1');
      expect(loaded?.concepts).toHaveLength(2);
      expect(loaded?.microTasks).toHaveLength(2);
      expect(loaded?.quizzes).toHaveLength(1);
      expect(store.countCourses()).toBe(1);
    });

    it('persists an update to course metadata', () => {
      store.saveCourse(courseFixture());
      store.saveCourse({ ...courseFixture(), title: 'Renamed' });
      expect(store.getCourse('course-1')?.title).toBe('Renamed');
    });

    it('lists courses in insertion order', () => {
      store.saveCourse(courseFixture(), { createdAt: T0 });
      store.saveCourse(
        { ...courseFixture(), id: 'course-2' },
        { createdAt: '2026-02-01T00:00:00.000Z' },
      );
      expect(store.listCourses().map((course) => course.id)).toEqual(['course-1', 'course-2']);
    });
  });

  describe('row boundary', () => {
    /*
     * The driver returns a bag of columns; the store is where one becomes a domain type. These rows
     * are written through raw SQL because the store cannot produce them, which is the point: a read
     * must report a malformed row instead of handing back a domain object with an `undefined` field.
     *
     * The malformed values target INTEGER columns. A value put into a TEXT column is coerced by
     * SQLite's column affinity (`7` becomes `'7'`), so a wrong type can only be observed where the
     * affinity conversion fails — an INTEGER column holding text, or an INTEGER holding a number that
     * is not the `0`/`1` a flag means.
     */
    it('reports an INTEGER column the driver returned as text', () => {
      store.saveCourse(courseFixture(), { createdAt: T0 });
      db.prepare('UPDATE concepts SET position = ? WHERE id = ?;').run('oops', 'c1');

      expect(() => store.getCourse('course-1')).toThrowError(RowParseError);
      expect(() => store.getCourse('course-1')).toThrowError(/concepts\.position/);
    });

    it('reports a flag column holding a value that is not 0 or 1', () => {
      db.prepare(
        `INSERT INTO outcomes
           (id, intervention_id, session_id, at, state, action, accepted, dismissed, task_completed)
         VALUES ('o1', 'i1', 's1', ?, 'READY', 'BREATHE', 2, 0, 0);`,
      ).run(T0);

      expect(() => store.listOutcomes('s1')).toThrowError(RowParseError);
      expect(() => store.listOutcomes('s1')).toThrowError(/outcomes\.accepted/);
    });
  });

  describe('materials', () => {
    it('stores and retrieves a material by content hash', () => {
      expect(store.saveMaterial(materialFixture())).toBe(true);
      expect(store.getMaterialByHash('hash-1')).toEqual(materialFixture());
    });

    it('refuses to store the same content twice', () => {
      store.saveMaterial(materialFixture());
      expect(store.saveMaterial(materialFixture('hash-1'))).toBe(false);
      expect(store.listMaterials()).toHaveLength(1);
    });
  });

  describe('sessions', () => {
    it('round-trips the engine state', () => {
      const engineState = createInitialState(T0);
      store.saveSession({
        session: {
          id: 'session-1',
          courseId: 'course-1',
          startedAt: T0,
          state: 'READY',
          completedTaskIds: [],
          updatedAt: T0,
        },
        engineState,
      });
      const loaded = store.getSession('session-1');
      expect(loaded?.engineState).toEqual(engineState);
      expect(loaded?.session.courseId).toBe('course-1');
    });

    it('finds the active session and ignores ended ones', () => {
      const engineState = createInitialState(T0);
      store.saveSession({
        session: {
          id: 'session-1',
          courseId: 'course-1',
          startedAt: T0,
          endedAt: '2026-01-01T01:00:00.000Z',
          state: 'READY',
          completedTaskIds: [],
          updatedAt: T0,
        },
        engineState,
      });
      expect(store.getActiveSession()).toBeNull();
      expect(store.getLatestSession()?.session.id).toBe('session-1');
    });

    it('updates an existing session on re-save', () => {
      const engineState = createInitialState(T0);
      const base = {
        session: {
          id: 'session-1',
          courseId: 'course-1',
          startedAt: T0,
          state: 'READY' as const,
          completedTaskIds: [],
          updatedAt: T0,
        },
        engineState,
      };
      store.saveSession(base);
      store.saveSession({
        ...base,
        engineState: { ...engineState, state: 'FOCUSED', completedTaskIds: ['t1'] },
      });
      const loaded = store.getSession('session-1');
      expect(loaded?.engineState.state).toBe('FOCUSED');
      expect(loaded?.session.state).toBe('FOCUSED');
      expect(loaded?.session.completedTaskIds).toEqual(['t1']);
    });

    it('carries the learner order onto the session, not only into the blob', () => {
      // The renderer only ever sees a `LearningSession`, so an order that reached `engine_state` and
      // stopped there would survive the reload and still be invisible to the screen that needs it.
      const engineState = { ...createInitialState(T0), taskOrder: ['t3', 't1'] };
      store.saveSession({
        session: {
          id: 'session-1',
          courseId: 'course-1',
          startedAt: T0,
          state: 'READY',
          completedTaskIds: [],
          taskOrder: ['t3', 't1'],
          updatedAt: T0,
        },
        engineState,
      });

      const loaded = store.getSession('session-1');
      expect(loaded?.session.taskOrder).toEqual(['t3', 't1']);
      expect(loaded?.engineState.taskOrder).toEqual(['t3', 't1']);
    });

    it('reads a session written before anyone could reorder anything as having no order', () => {
      /*
       * The JSON in the row is the only record, so an older database has no `taskOrder` key at all.
       * Handing `undefined` up would make every reader distinguish "no order" from "an empty order" -
       * two names for one situation - and the row is written by every dispatch, so this is the state
       * every existing profile is in.
       */
      const engineState = { ...createInitialState(T0) } as Record<string, unknown>;
      delete engineState['taskOrder'];
      store.saveSession({
        session: {
          id: 'session-legacy',
          courseId: 'course-1',
          startedAt: T0,
          state: 'READY',
          completedTaskIds: [],
          updatedAt: T0,
        },
        engineState: engineState as unknown as ReturnType<typeof createInitialState>,
      });

      expect(store.getSession('session-legacy')?.session.taskOrder).toEqual([]);
    });
  });

  describe('events', () => {
    it('appends events and rejects duplicates', () => {
      expect(store.appendEvent(eventFixture('e1', T0))).toBe(true);
      expect(store.appendEvent(eventFixture('e1', T0))).toBe(false);
      expect(store.listEvents('session-1')).toHaveLength(1);
    });

    it('returns events in chronological order', () => {
      store.appendEvent(eventFixture('e2', '2026-01-01T00:00:02.000Z'));
      store.appendEvent(eventFixture('e1', '2026-01-01T00:00:01.000Z'));
      expect(store.listEvents('session-1').map((event) => event.id)).toEqual(['e1', 'e2']);
    });

    it('counts events, optionally filtered by type', () => {
      store.appendEvent(eventFixture('e1', T0));
      store.appendEvent({
        id: 'e2',
        sessionId: 'session-1',
        at: T0,
        type: 'TAB_LEFT',
        source: 'extension',
        payload: {},
      });
      expect(store.countEvents('session-1')).toBe(2);
      expect(store.countEvents('session-1', 'TAB_LEFT')).toBe(1);
    });
  });

  describe('checkpoints', () => {
    const checkpoint = (id: string, createdAt: string): LearningCheckpoint => ({
      id,
      sessionId: 'session-1',
      conceptId: 'c1',
      conceptTitle: 'BST recap',
      goal: 'Recall the invariant',
      mastered: ['ordering'],
      unresolved: ['rotations'],
      currentTaskId: 't1',
      currentTaskTitle: 'Recall the invariant',
      courseStep: 2,
      frictionState: 'INTERRUPTED',
      nextBestAction: { key: 'action.read.summarise', params: { title: 'Recall the invariant' } },
      createdAt,
    });

    it('returns the most recent checkpoint', () => {
      store.saveCheckpoint(checkpoint('cp1', '2026-01-01T00:00:01.000Z'));
      store.saveCheckpoint(checkpoint('cp2', '2026-01-01T00:00:02.000Z'));
      expect(store.getLatestCheckpoint('session-1')?.id).toBe('cp2');
    });

    it('preserves array fields', () => {
      store.saveCheckpoint(checkpoint('cp1', T0));
      expect(store.getCheckpoint('cp1')).toMatchObject({
        mastered: ['ordering'],
        unresolved: ['rotations'],
        frictionState: 'INTERRUPTED',
      });
    });

    it('returns null when there is no checkpoint', () => {
      expect(store.getLatestCheckpoint('session-1')).toBeNull();
    });
  });

  describe('interventions', () => {
    const intervention = (id: string, at: string): Intervention => ({
      id,
      sessionId: 'session-1',
      at,
      state: 'CONFUSED',
      action: 'HINT',
      reason: { key: 'reason.confused.hint', params: {} },
      shownAt: at,
    });

    it('round-trips an intervention with its message descriptor', () => {
      store.saveIntervention(intervention('i1', T0));
      expect(store.getIntervention('i1')).toEqual(intervention('i1', T0));
    });

    it('round-trips the request an intervention answers', () => {
      // The column is what makes "has this request been answered" readable after a restart rather than
      // guessed at from timestamps, so losing it silently would restore the bug it exists to remove.
      store.saveIntervention({
        ...intervention('i3', T0),
        answersRequestId: 'HELP_REQUESTED:2026-01-01T00:00:00.000Z',
      });
      expect(store.getIntervention('i3')?.answersRequestId).toBe(
        'HELP_REQUESTED:2026-01-01T00:00:00.000Z',
      );
    });

    it('reads an intervention that answers nothing as having no request', () => {
      // Every intervention the agent showed unasked, and every row written before the column existed.
      store.saveIntervention(intervention('i4', T0));
      expect(store.getIntervention('i4')?.answersRequestId).toBeUndefined();
    });

    it('preserves interpolation params', () => {
      store.saveIntervention({
        ...intervention('i2', T0),
        reason: { key: 'reason.overloaded', params: { count: '3' } },
      });
      expect(store.getIntervention('i2')?.reason).toEqual({
        key: 'reason.overloaded',
        params: { count: '3' },
      });
    });

    it('lists interventions for a session in order', () => {
      store.saveIntervention(intervention('i2', '2026-01-01T00:00:02.000Z'));
      store.saveIntervention(intervention('i1', '2026-01-01T00:00:01.000Z'));
      expect(store.listInterventions('session-1').map((item) => item.id)).toEqual(['i1', 'i2']);
    });

    it('is idempotent by intervention id', () => {
      store.saveIntervention(intervention('i1', T0));
      store.saveIntervention(intervention('i1', T0));
      expect(store.listInterventions('session-1')).toHaveLength(1);
    });

    it('returns null for an unknown intervention', () => {
      expect(store.getIntervention('missing')).toBeNull();
    });
  });

  describe('outcomes', () => {
    it('round-trips an outcome including null latency', () => {
      const outcome: InterventionOutcome = {
        id: 'o1',
        interventionId: 'i1',
        sessionId: 'session-1',
        at: T0,
        state: 'CONFUSED',
        action: 'HINT',
        accepted: true,
        dismissed: false,
        taskCompleted: true,
        resumeLatencyMs: null,
        quizOutcome: 'correct',
      };
      store.saveOutcome(outcome);
      expect(store.listOutcomes('session-1')).toEqual([outcome]);
    });

    it('is idempotent by outcome id', () => {
      const outcome: InterventionOutcome = {
        id: 'o1',
        interventionId: 'i1',
        sessionId: 'session-1',
        at: T0,
        state: 'CONFUSED',
        action: 'HINT',
        accepted: true,
        dismissed: false,
        taskCompleted: false,
        resumeLatencyMs: 1234,
        quizOutcome: null,
      };
      store.saveOutcome(outcome);
      store.saveOutcome(outcome);
      expect(store.listOutcomes('session-1')).toHaveLength(1);
    });
  });

  describe('resume timing', () => {
    it('records when the card was shown', () => {
      store.saveResumeShown('cp1', 'session-1', T0);
      expect(store.getResumeTiming('cp1')).toEqual({
        checkpointId: 'cp1',
        shownAt: T0,
        acceptedAt: undefined,
        dismissedAt: undefined,
        resumeLatencyMs: undefined,
      });
    });

    it('computes resume latency when the learner accepts', () => {
      store.saveResumeShown('cp1', 'session-1', T0);
      const timing = store.markResumeDecided('cp1', 'accepted', '2026-01-01T00:00:07.500Z');
      expect(timing?.resumeLatencyMs).toBe(7_500);
      expect(timing?.acceptedAt).toBe('2026-01-01T00:00:07.500Z');
    });

    it('clears latency when the learner dismisses', () => {
      store.saveResumeShown('cp1', 'session-1', T0);
      const timing = store.markResumeDecided('cp1', 'dismissed', '2026-01-01T00:00:03.000Z');
      expect(timing?.resumeLatencyMs).toBeUndefined();
      expect(timing?.dismissedAt).toBe('2026-01-01T00:00:03.000Z');
    });

    it('returns null when deciding on an unknown card', () => {
      expect(store.markResumeDecided('missing', 'accepted', T0)).toBeNull();
    });
  });

  describe('meta', () => {
    it('clears presence rows across launches while preserving preferences', () => {
      store.setMeta('presence:previous', 'record');
      store.setMeta('presenceMode', 'tray');
      store.clearPresenceRecords();
      expect(store.getMeta('presence:previous')).toBeNull();
      expect(store.getMeta('presenceMode')).toBe('tray');
    });

    it('stores and updates key/value metadata', () => {
      store.setMeta('seeded', 'true');
      store.setMeta('seeded', 'false');
      expect(store.getMeta('seeded')).toBe('false');
      expect(store.getMeta('absent')).toBeNull();
    });
  });

  describe('mood entries', () => {
    it('stores one answer per day, and a second answer replaces the first', () => {
      store.saveMoodEntry({ date: '2026-06-15', mood: 3, note: 'ok', updatedAt: T0 });
      expect(store.getMoodEntry('2026-06-15')).toEqual({
        date: '2026-06-15',
        mood: 3,
        note: 'ok',
        updatedAt: T0,
      });

      // The date is the key: "how was today" has one answer, not a stream of them.
      store.saveMoodEntry({ date: '2026-06-15', mood: 5, note: '', updatedAt: T0 });
      expect(store.listMoodEntries()).toHaveLength(1);
      expect(store.getMoodEntry('2026-06-15')?.mood).toBe(5);
    });

    it('reads history newest day first, up to the limit', () => {
      store.saveMoodEntry({ date: '2026-06-13', mood: 2, note: '', updatedAt: T0 });
      store.saveMoodEntry({ date: '2026-06-15', mood: 4, note: '', updatedAt: T0 });
      store.saveMoodEntry({ date: '2026-06-14', mood: 3, note: '', updatedAt: T0 });

      expect(store.listMoodEntries(2).map((entry) => entry.date)).toEqual([
        '2026-06-15',
        '2026-06-14',
      ]);
      expect(store.getMoodEntry('2026-06-12')).toBeNull();
    });
  });

  describe('data integrity', () => {
    it('persists across close and reopen for a file-backed database', () => {
      const file = join(tmpdir(), `focusloop-test-${randomUUID()}.sqlite`);
      try {
        const first = openDatabase(file);
        const firstStore = new FocusLoopStore(first);
        firstStore.initialize();
        firstStore.saveCourse(courseFixture());
        firstStore.setMeta('locale', 'zh');
        const rescueOutcome: InterventionOutcome = {
          id: 'rescue-outcome-1',
          interventionId: 'rescue-intervention-1',
          sessionId: 'session-1',
          at: T0,
          state: 'CONFUSED',
          action: 'BREAK',
          accepted: true,
          dismissed: false,
          taskCompleted: false,
          resumeLatencyMs: null,
          quizOutcome: null,
          acceptedAt: '2026-01-01T00:00:05.000Z',
          continuedAt: '2026-01-01T00:00:20.000Z',
        };
        firstStore.saveOutcome(rescueOutcome);
        firstStore.close();

        const second = openDatabase(file);
        const secondStore = new FocusLoopStore(second);
        secondStore.initialize();
        expect(secondStore.getCourse('course-1')).toEqual(courseFixture());
        // The interface language is stored here, which is why switching it
        // survives a restart.
        expect(secondStore.getMeta('locale')).toBe('zh');
        expect(secondStore.listOutcomes('session-1')).toEqual([rescueOutcome]);
        secondStore.close();
      } finally {
        rmSync(file, { force: true });
        rmSync(`${file}-wal`, { force: true });
        rmSync(`${file}-shm`, { force: true });
      }
    });

    /*
     * The delete-everything path (#10), one level down: the file is removed underneath a store that the
     * engine and every IPC handler already hold. Replacing the store object instead would leave all of
     * them pointing at a closed database, so the connection is what moves.
     */
    it('moves onto a new database in place when the file behind it was deleted', () => {
      const file = join(tmpdir(), `focusloop-test-${randomUUID()}.sqlite`);
      const store = new FocusLoopStore(openDatabase(file));
      try {
        store.initialize();
        store.saveCourse(courseFixture());
        store.setMeta('locale', 'zh');

        // This is what the delete does: close the handle, remove the files, open a fresh database at the
        // same path. Nothing about the store object changes, which is the property under test.
        store.close();
        rmSync(file, { force: true });
        rmSync(`${file}-wal`, { force: true });
        rmSync(`${file}-shm`, { force: true });

        // A brand-new file is an unmigrated one, so this is where the schema comes back.
        expect(store.replaceDatabase(openDatabase(file)).length).toBeGreaterThan(0);
        expect(store.getCourse('course-1')).toBeNull();
        /*
         * The learner's row is gone and the default is back, which is the difference between "the
         * database is empty" and "the app is in its first-run state": the migration seeds the defaults,
         * so `en` here is the same value a fresh install would have rather than a leftover.
         */
        expect(store.getMeta('locale')).toBe('en');

        // And it is a working database rather than merely an empty one.
        store.saveCourse(courseFixture());
        expect(store.getCourse('course-1')).toEqual(courseFixture());
      } finally {
        // Closed here rather than at the end of the body: a failing assertion would otherwise leave the
        // replacement handle open, and the unlink would fail with an unrelated EPERM that hides the real
        // failure behind it.
        store.close();
        rmSync(file, { force: true });
        rmSync(`${file}-wal`, { force: true });
        rmSync(`${file}-shm`, { force: true });
      }
    });

    /*
     * The other half of the same call, and the reason `connected` is not set until the schema is up on the new
     * handle: a replacement that cannot be brought up has to leave the store saying it has no working
     * connection, rather than claiming one it does not have.
     *
     * A stub rather than a real closed handle, so the trigger is the migration failing (which is what happens
     * when a file cannot be used as a database) and the assertion can be about the handle itself: closed
     * exactly once, by the store, instead of being closed again by `close` at some later point.
     */
    it('stays closed when the replacement cannot be brought up', () => {
      const handle = {
        exec: (): void => {
          throw new Error('the schema could not be brought up');
        },
        prepare: (): never => {
          throw new Error('not reached');
        },
        transaction: <T>(fn: () => T): (() => T) => fn,
        close: vi.fn(),
      };

      expect(() => store.replaceDatabase(handle)).toThrow('the schema could not be brought up');
      expect(handle.close).toHaveBeenCalledTimes(1);

      // No working connection, and the store knows it: its own teardown touches nothing rather than closing a
      // handle it does not own any more.
      expect(() => store.close()).not.toThrow();
      expect(handle.close).toHaveBeenCalledTimes(1);

      // And a healthy replacement still lands, so the state is recoverable rather than terminal.
      store.replaceDatabase(openDatabase(':memory:'));
      expect(store.getMeta('locale')).toBe('en');
    });

    it('keeps sessions isolated from one another', () => {
      const engineState = createInitialState(T0);
      for (const id of ['session-1', 'session-2']) {
        store.saveSession({
          session: {
            id,
            courseId: 'course-1',
            startedAt: T0,
            state: 'READY',
            completedTaskIds: [],
            updatedAt: T0,
          },
          engineState,
        });
      }
      store.appendEvent(eventFixture('e1', T0));
      expect(store.listEvents('session-1')).toHaveLength(1);
      expect(store.listEvents('session-2')).toHaveLength(0);
    });
  });

  describe('learner preferences (AG7.4/7.6)', () => {
    const PREF = {
      id: 'pref-1',
      sessionId: 'session-1',
      scope: 'task-size' as const,
      value: { preferredStepMinutes: 2 },
      evidence: {
        windowStart: '2026-01-01T00:00:00.000Z',
        windowEnd: '2026-01-08T00:00:00.000Z',
        sampleSize: 6,
      },
      source: 'ag6.task-size',
      confirmedAt: '2026-01-08T00:05:00.000Z',
      expiresAt: null,
      createdAt: '2026-01-08T00:05:00.000Z',
    };

    it('stores what the learner can read back — scope, value, evidence, source', () => {
      expect(store.insertLearnerPreference(PREF)).toBe(true);
      expect(store.insertLearnerPreference(PREF)).toBe(false); // one id, one row

      const rows = store.listLearnerPreferences('session-1');
      expect(rows).toHaveLength(1);
      expect(rows[0]).toEqual(PREF);
      expect(store.listLearnerPreferences('session-2')).toEqual([]);
    });

    it("round-trips every scope's value through its own vocabulary (AG6.1)", () => {
      const common = {
        sessionId: 'session-1',
        evidence: {
          windowStart: '2026-01-01T00:00:00.000Z',
          windowEnd: '2026-01-08T00:00:00.000Z',
          sampleSize: 4,
        },
        source: 'ag6.spec',
        confirmedAt: null,
        expiresAt: null,
        createdAt: '2026-01-08T00:05:00.000Z',
      };
      const fixtures: readonly LearnerPreference[] = [
        { ...common, id: 'pref-ts', scope: 'task-size', value: { preferredStepMinutes: 5 } },
        {
          ...common,
          id: 'pref-iv',
          scope: 'intervention',
          value: {
            welcomed: [{ action: 'HINT', count: 3 }],
            refused: [{ action: 'BREAK', count: 1 }],
          },
        },
        {
          ...common,
          id: 'pref-ex',
          scope: 'explanation',
          value: { modes: [{ mode: 'EXPLAIN', count: 2 }] },
        },
        { ...common, id: 'pref-rs', scope: 'resume', value: { style: 'recap' } },
      ];

      for (const fixture of fixtures) {
        expect(store.insertLearnerPreference(fixture)).toBe(true);
        const back = store.listLearnerPreferences('session-1').find((row) => row.id === fixture.id);
        expect(back?.scope).toBe(fixture.scope);
        expect(back?.value).toEqual(fixture.value);
      }
      expect(store.listLearnerPreferences('session-1')).toHaveLength(fixtures.length);
    });

    it('refuses a value its scope does not describe — both the wrong shape and the wrong bound', () => {
      // A resume value wearing a task-size scope: the discriminated union says no, and so does the
      // store. The double cast is the point — this is the caller the compiler never saw, the one
      // the runtime rule exists for.
      expect(() =>
        store.insertLearnerPreference({
          ...PREF,
          id: 'pref-mismatch',
          value: { style: 'brief' },
        } as unknown as LearnerPreference),
      ).toThrow(RangeError);
      // In-vocabulary key, out-of-vocabulary number.
      expect(() =>
        store.insertLearnerPreference({
          ...PREF,
          id: 'pref-bound',
          value: { preferredStepMinutes: 99 },
        }),
      ).toThrow(RangeError);
      // Neither row exists: the throw was before the insert.
      expect(
        store.listLearnerPreferences('session-1').some((row) => row.id === 'pref-mismatch'),
      ).toBe(false);
    });

    it('reads loudly when a stored value no longer fits its scope', () => {
      store.insertLearnerPreference(PREF);
      // Corrupt the row the way a future migration or a hand-edited database might: a trait-shaped
      // value under a task-size scope. Reading it must fail rather than hand the panel a claim.
      db.prepare('UPDATE learner_preferences SET value = ? WHERE id = ?;').run(
        JSON.stringify({ note: 'is avoidant when confused' }),
        'pref-1',
      );
      expect(() => store.listLearnerPreferences('session-1')).toThrow(RangeError);
    });

    it('rejects a preference whose evidence is not a window and a sample', () => {
      const evidenceless = {
        ...PREF,
        id: 'pref-bad',
        evidence: undefined,
      } as unknown as typeof PREF;
      expect(() => store.insertLearnerPreference(evidenceless)).toThrow(RangeError);

      const zeroSample = {
        ...PREF,
        id: 'pref-bad2',
        evidence: { ...PREF.evidence, sampleSize: 0 },
      };
      expect(() => store.insertLearnerPreference(zeroSample)).toThrow(RangeError);

      const backwards = {
        ...PREF,
        id: 'pref-bad3',
        evidence: {
          windowStart: '2026-01-08T00:00:00.000Z',
          windowEnd: '2026-01-01T00:00:00.000Z',
          sampleSize: 3,
        },
      };
      expect(() => store.insertLearnerPreference(backwards)).toThrow(RangeError);
    });

    it('deletes only the row the session owns, and audits without content', () => {
      store.insertLearnerPreference(PREF);
      store.insertLearnerPreference({ ...PREF, id: 'pref-2', sessionId: 'session-2' });

      // Another session's row is not deleted by this session's request: 0 rows, no throw.
      expect(
        store.deleteLearnerPreference('pref-2', 'session-1', '2026-01-09T00:00:00.000Z', 'user'),
      ).toBe(false);
      expect(store.listLearnerPreferences('session-2')).toHaveLength(1);

      expect(
        store.deleteLearnerPreference('pref-1', 'session-1', '2026-01-09T00:00:00.000Z', 'user'),
      ).toBe(true);
      // The second delete is a completed no-op, not an error.
      expect(
        store.deleteLearnerPreference('pref-1', 'session-1', '2026-01-09T00:00:01.000Z', 'user'),
      ).toBe(false);
      expect(store.listLearnerPreferences('session-1')).toEqual([]);

      // The audit is opaque: ids and times and an actor — no scope, no value, no evidence.
      const audits = store.listPreferenceDeletions('session-1');
      expect(audits).toHaveLength(1);
      expect(Object.keys(audits[0]!).sort()).toEqual(['actor', 'deletedAt', 'preferenceId']);
      expect(audits[0]!.preferenceId).toBe('pref-1');
      // And it is *in the database*, read raw rather than through the mapper's shape.
      const raw = db
        .prepare(
          'SELECT session_id, preference_id, deleted_at, actor FROM learner_preference_deletions;',
        )
        .all() as Record<string, unknown>[];
      expect(raw).toHaveLength(1);
      expect(Object.keys(raw[0]!).sort()).toEqual([
        'actor',
        'deleted_at',
        'preference_id',
        'session_id',
      ]);
    });
  });

  describe('episodic memory by time window (AG7.3)', () => {
    function event(
      id: string,
      sessionId: string,
      at: string,
    ): Parameters<FocusLoopStore['appendEvent']>[0] {
      return {
        id,
        sessionId,
        at,
        type: 'TASK_STARTED',
        source: 'user',
        payload: { taskId: 't1' },
      };
    }

    it('filters a windowed list by since/until and honours the caller’s limit', () => {
      for (let index = 1; index <= 5; index += 1) {
        store.appendEvent(event(`e-w${index}`, 'session-1', `2026-01-0${index}T00:00:00.000Z`));
      }

      const since = store.listEpisodicMemory('session-1', {
        limit: 10,
        since: '2026-01-03T00:00:00.000Z',
      });
      expect(since.map((row) => row.at)).toEqual([
        '2026-01-05T00:00:00.000Z',
        '2026-01-04T00:00:00.000Z',
        '2026-01-03T00:00:00.000Z',
      ]);

      const until = store.listEpisodicMemory('session-1', {
        limit: 10,
        until: '2026-01-02T00:00:00.000Z',
      });
      expect(until.map((row) => row.at)).toEqual([
        '2026-01-02T00:00:00.000Z',
        '2026-01-01T00:00:00.000Z',
      ]);

      // The limit is a bound, not a page size the caller can talk its way past.
      const limited = store.listEpisodicMemory('session-1', { limit: 2 });
      expect(limited).toHaveLength(2);
      expect(limited[0]!.at).toBe('2026-01-05T00:00:00.000Z');
    });

    it('cleans rows past the cutoff, spares the excluded session entirely, and audits opaquely', () => {
      store.appendEvent(event('e-old-a', 'session-a', '2025-06-01T00:00:00.000Z'));
      store.appendEvent(event('e-old-b', 'session-b', '2025-06-01T00:00:00.000Z'));
      store.appendEvent(event('e-new-a', 'session-a', '2026-06-01T00:00:00.000Z'));

      const result = store.cleanupEpisodicMemory({
        auditId: 'cleanup-1',
        cutoffAt: '2026-01-01T00:00:00.000Z',
        clearedAt: '2026-06-15T00:00:00.000Z',
        actor: 'user',
        excludeSessionId: 'session-b',
      });

      // Old rows of the cleaned session go; new rows and the excluded session's rows do not.
      expect(store.listEvents('session-a').map((row) => row.id)).toEqual(['e-new-a']);
      expect(store.listEvents('session-b').map((row) => row.id)).toEqual(['e-old-b']);
      expect(result.clearedCount).toBe(1);
      expect(result.sessionIds).toEqual(['session-a']);

      // The audit answers when, how much, and which opaque ids — and nothing else.
      const audits = store.listEpisodicCleanups();
      expect(audits).toHaveLength(1);
      expect(audits[0]).toMatchObject({ id: 'cleanup-1', actor: 'user', clearedCount: 1 });
      const raw = db
        .prepare(
          'SELECT id, cutoff_at, cleared_at, actor, session_ids, cleared_count FROM episodic_memory_cleanups;',
        )
        .all() as Record<string, unknown>[];
      expect(Object.keys(raw[0]!).sort()).toEqual([
        'actor',
        'cleared_at',
        'cleared_count',
        'cutoff_at',
        'id',
        'session_ids',
      ]);
      expect(raw[0]!['session_ids']).toBe('["session-a"]');

      // Idempotent: a second run removes what is already gone and records nothing new.
      const again = store.cleanupEpisodicMemory({
        auditId: 'cleanup-2',
        cutoffAt: '2026-01-01T00:00:00.000Z',
        clearedAt: '2026-06-15T00:00:01.000Z',
        actor: 'user',
        excludeSessionId: 'session-b',
      });
      expect(again.clearedCount).toBe(0);
      expect(again.sessionIds).toEqual([]);
      expect(store.listEpisodicCleanups()).toHaveLength(1);
    });

    it('never writes a course or catalog table', () => {
      store.saveCourse(courseFixture(), { source: 'imported' });
      store.saveSession({
        session: {
          id: 'session-a',
          courseId: 'course-1',
          startedAt: '2025-01-01T00:00:00.000Z',
          state: 'FOCUSED',
          currentTaskId: 't1',
          completedTaskIds: [],
          updatedAt: '2025-01-01T00:00:00.000Z',
        },
        engineState: createInitialState('2025-01-01T00:00:00.000Z'),
      });
      store.appendEvent(event('e-old', 'session-a', '2025-06-01T00:00:00.000Z'));

      store.cleanupEpisodicMemory({
        auditId: 'cleanup-x',
        cutoffAt: '2026-01-01T00:00:00.000Z',
        clearedAt: '2026-06-15T00:00:00.000Z',
        actor: 'user',
        excludeSessionId: '',
      });

      // The session row and the course survive their own memory being cleaned (ADR 0001's line).
      expect(store.getSession('session-a')).not.toBeNull();
      expect(store.getCourse('course-1')).not.toBeNull();
      expect(store.listEvents('session-a')).toEqual([]);
    });
  });

  describe('executed rewrite reads (AG6.2)', () => {
    function proposalFor(id: string, payload: Record<string, unknown>, executedAt?: string): void {
      store.insertAgentProposal({
        id,
        sessionId: 'session-1',
        kind: 'structural-write',
        payload,
        proposedAt: '2026-01-01T00:00:00.000Z',
        expiresAt: '2126-01-01T00:00:00.000Z',
        proposalHash: `hash-${id}`,
        stateFingerprint: 'fp',
        idempotencyKey: `key-${id}`,
        createdBy: 'spec',
      });
      if (executedAt === undefined) return;
      store.markAgentProposalConfirmed(id, executedAt);
      store.markAgentProposalExecuted(id, `evt-${id}`, executedAt);
    }

    it('reads executed rewrites, and skips everything that is not one', () => {
      proposalFor(
        'rw-1',
        { rewrite: { taskId: 't1', estimatedMinutes: 2 } },
        '2026-01-03T00:00:00.000Z',
      );
      proposalFor(
        'rw-2',
        { rewrite: { taskId: 't1', estimatedMinutes: 1 } },
        '2026-01-02T00:00:00.000Z',
      );
      // Executed, but a generic proposal — no rewrite in its payload.
      proposalFor('generic-1', { op: 'demo' }, '2026-01-04T00:00:00.000Z');
      // A rewrite that was never executed: intent, not history.
      proposalFor('rw-proposed', { rewrite: { taskId: 't1', estimatedMinutes: 5 } });
      // Executed, but the minutes are not a number — not a size anyone lived with.
      proposalFor(
        'rw-bad-minutes',
        { rewrite: { estimatedMinutes: 'two' } },
        '2026-01-05T00:00:00.000Z',
      );

      expect(store.listExecutedTaskRewrites('session-1')).toEqual([
        { executedAt: '2026-01-02T00:00:00.000Z', minutes: 1 },
        { executedAt: '2026-01-03T00:00:00.000Z', minutes: 2 },
      ]);
      // Another session's rewrites are not this session's evidence.
      expect(store.listExecutedTaskRewrites('session-2')).toEqual([]);
    });
  });

  describe('agent memory counts (AG7.5)', () => {
    it('counts and dates each episodic source for one session, and never another session', () => {
      store.appendEvent({
        id: 'e1',
        sessionId: 'session-1',
        at: '2026-01-01T00:01:00.000Z',
        type: 'TASK_STARTED',
        source: 'user',
        payload: { taskId: 't1' },
      });
      store.appendEvent({
        id: 'e2',
        sessionId: 'session-2',
        at: '2026-01-01T00:02:00.000Z',
        type: 'TASK_STARTED',
        source: 'user',
        payload: { taskId: 't1' },
      });
      store.saveCheckpoint({
        id: 'cp1',
        sessionId: 'session-1',
        conceptId: 'c1',
        conceptTitle: 'Rotations',
        goal: 'Read',
        mastered: [],
        unresolved: [],
        currentTaskId: 't1',
        currentTaskTitle: 'Read one',
        courseStep: 1,
        frictionState: 'FOCUSED',
        nextBestAction: { key: 'action.practice.example', params: { title: 'Read one' } },
        createdAt: '2026-01-01T00:03:00.000Z',
      });

      const counts = store.agentMemoryCounts('session-1');
      const bySource = new Map(counts.map((row) => [row.source, row]));
      expect(bySource.get('learning_events')).toEqual({
        source: 'learning_events',
        count: 1,
        latestAt: '2026-01-01T00:01:00.000Z',
      });
      expect(bySource.get('checkpoints')?.count).toBe(1);
      expect(bySource.get('checkpoints')?.latestAt).toBe('2026-01-01T00:03:00.000Z');
      // Every episodic source is answered, including the ones this fixture never wrote, plus the
      // preference row that exists as a count of zero until AG7.4 builds the table (#214).
      for (const source of [
        'interventions',
        'outcomes',
        'resume_cards',
        'agent_proposals',
        'learner_preferences',
      ]) {
        expect(bySource.get(source as 'interventions')?.count).toBe(0);
      }
      // session-2's event is not counted for session-1.
      expect(bySource.get('learning_events')?.count).toBe(1);
    });

    it('survives the preference table not existing yet (#214)', () => {
      const counts = store.agentMemoryCounts('session-1');
      expect(counts.find((row) => row.source === 'learner_preferences')).toEqual({
        source: 'learner_preferences',
        count: 0,
        latestAt: null,
      });
    });
  });

  describe('agent memory clear', () => {
    const T = '2026-01-01T00:00:00.000Z';

    function seedSession(id = 'session-1'): void {
      store.saveCourse(courseFixture());
      store.saveSession({
        session: {
          id,
          courseId: 'course-1',
          startedAt: T,
          state: 'READY',
          completedTaskIds: ['t1'],
          updatedAt: T,
        },
        engineState: createInitialState(T),
      });
    }

    it('physically deletes episodic rows for one session', () => {
      seedSession();
      store.appendEvent({
        id: 'e1',
        sessionId: 'session-1',
        at: T,
        type: 'TASK_STARTED',
        source: 'user',
        payload: { taskId: 't1' },
      });
      store.saveCheckpoint({
        id: 'cp1',
        sessionId: 'session-1',
        conceptId: 'c1',
        conceptTitle: 'C',
        goal: 'G',
        mastered: [],
        unresolved: [],
        currentTaskId: 't1',
        currentTaskTitle: 'T',
        courseStep: 1,
        frictionState: 'FOCUSED',
        nextBestAction: { key: 'action.read.summarise', params: {} },
        createdAt: T,
      });

      expect(store.listEvents('session-1').length).toBeGreaterThan(0);
      expect(store.listCheckpoints('session-1').length).toBeGreaterThan(0);

      store.clearSessionEpisodic('session-1');

      expect(store.listEvents('session-1')).toEqual([]);
      expect(store.listCheckpoints('session-1')).toEqual([]);
      expect(store.getSession('session-1')).not.toBeNull();
      expect(store.getCourse('course-1')).not.toBeNull();
    });

    it('deletes a resume card whose checkpoint row is already gone', () => {
      seedSession();
      /*
       * A card can outlive its checkpoint. The delete used to go through
       * `checkpoint_id IN (SELECT id FROM checkpoints WHERE session_id = ?)`, which cannot match a card
       * whose checkpoint is missing — so this row survived a "clear" and stayed readable.
       */
      store.saveResumeShown('checkpoint-that-does-not-exist', 'session-1', T);
      expect(store.listResumeTimings('session-1')).toHaveLength(1);

      store.clearSessionEpisodic('session-1');

      expect(store.listResumeTimings('session-1')).toEqual([]);
    });

    it('deletes proposal rows for the session, so a cleared proposal is not readable', () => {
      seedSession();
      /*
       * The proposal payload is built from the learner's own context, so a row that survives the clear
       * is personal content that is still queryable — the failure ADR 0001 exists to prevent.
       * `agent_proposals` landed after the ADR was written, and the delete did not cover it.
       */
      store.insertAgentProposal({
        id: 'p1',
        sessionId: 'session-1',
        kind: 'structural-write',
        payload: { excerpt: 'LEARNER_MATERIAL_EXCERPT' },
        proposedAt: T,
        expiresAt: T,
        proposalHash: 'hash-1',
        stateFingerprint: 'fp-1',
        idempotencyKey: 'k1',
        createdBy: 'test-tool',
      });
      expect(store.getAgentProposal('p1')).not.toBeNull();

      store.clearSessionEpisodic('session-1');

      expect(store.getAgentProposal('p1')).toBeNull();
      expect(store.getAgentProposalByIdempotencyKey('k1')).toBeNull();
    });

    it('records an opaque clear audit once', () => {
      seedSession();
      expect(store.recordAgentMemoryClear('session-1', T, 'user')).toBe(true);
      expect(store.recordAgentMemoryClear('session-1', T, 'user')).toBe(false);
      expect(store.getAgentMemoryClear('session-1')).toEqual({
        sessionId: 'session-1',
        clearedAt: T,
        actor: 'user',
      });
      expect(store.getAgentMemoryClear('missing')).toBeNull();
    });
  });

  describe('agent proposals', () => {
    const T = '2026-09-25T12:00:00.000Z';
    const proposal = (id = 'p1', key = 'k1') => ({
      id,
      sessionId: 'session-1',
      kind: 'structural-write' as const,
      payload: { op: 'demo' },
      proposedAt: T,
      expiresAt: '2026-09-25T12:05:00.000Z',
      proposalHash: 'hash-1',
      stateFingerprint: 'fp-1',
      idempotencyKey: key,
      createdBy: 'test-tool',
    });

    it('inserts and round-trips a proposal', () => {
      expect(store.insertAgentProposal(proposal())).toBe(true);
      const loaded = store.getAgentProposal('p1');
      expect(loaded?.proposal.id).toBe('p1');
      expect(loaded?.proposal.createdBy).toBe('test-tool');
      expect(loaded?.status).toBe('proposed');
      expect(loaded?.proposal.payload).toEqual({ op: 'demo' });
    });

    it('rejects a duplicate id or idempotency key', () => {
      expect(store.insertAgentProposal(proposal('p1', 'k1'))).toBe(true);
      expect(store.insertAgentProposal(proposal('p1', 'k2'))).toBe(false);
      expect(store.insertAgentProposal(proposal('p2', 'k1'))).toBe(false);
    });

    it('looks up by idempotency key', () => {
      store.insertAgentProposal(proposal('p1', 'k1'));
      expect(store.getAgentProposalByIdempotencyKey('k1')?.proposal.id).toBe('p1');
      expect(store.getAgentProposalByIdempotencyKey('nope')).toBeNull();
    });

    it('advances proposed → confirmed → executed, and refuses bad transitions', () => {
      store.insertAgentProposal(proposal());
      expect(store.markAgentProposalConfirmed('p1', T)).toBe(true);
      expect(store.markAgentProposalConfirmed('p1', T)).toBe(false);
      expect(store.markAgentProposalExecuted('p1', 'e1', T)).toBe(true);
      expect(store.markAgentProposalExecuted('p1', 'e2', T)).toBe(false);
      expect(store.markAgentProposalConfirmed('p1', T)).toBe(false);

      const loaded = store.getAgentProposal('p1');
      expect(loaded?.status).toBe('executed');
      expect(loaded?.eventId).toBe('e1');
      expect(loaded?.executedAt).toBe(T);
    });

    it('refuses from proposed or confirmed but not from executed', () => {
      store.insertAgentProposal(proposal('p1', 'k1'));
      expect(store.markAgentProposalRefused('p1', 'expired', T)).toBe(true);
      expect(store.markAgentProposalRefused('p1', 'expired', T)).toBe(false);

      store.insertAgentProposal(proposal('p2', 'k2'));
      expect(store.markAgentProposalConfirmed('p2', T)).toBe(true);
      expect(store.markAgentProposalRefused('p2', 'state-changed', T)).toBe(true);

      store.insertAgentProposal(proposal('p3', 'k3'));
      store.markAgentProposalConfirmed('p3', T);
      store.markAgentProposalExecuted('p3', 'e3', T);
      expect(store.markAgentProposalRefused('p3', 'expired', T)).toBe(false);
    });

    it('returns null for unknown proposal ids', () => {
      expect(store.getAgentProposal('missing')).toBeNull();
      expect(store.getAgentProposalByIdempotencyKey('missing')).toBeNull();
    });
  });

  describe('tool calls', () => {
    const T = '2026-01-01T00:05:00.000Z';

    function toolCall(overrides: Partial<ToolCall> = {}): ToolCall {
      return {
        id: 'tc-1',
        sessionId: 'session-1',
        tool: 'readCurrentTask',
        args: {},
        status: 'ok',
        confirmation: null,
        error: null,
        at: T,
        idempotencyKey: null,
        ...overrides,
      };
    }

    it('round-trips a call with its args, and the refusal reason when there is one', () => {
      expect(store.insertToolCall(toolCall({ args: { id: 'c1' } }))).toBe(true);
      expect(
        store.insertToolCall(
          toolCall({ id: 'tc-2', tool: 'dropTable', status: 'refused', error: 'unknown-tool' }),
        ),
      ).toBe(true);

      const rows = store.listToolCalls('session-1');
      expect(rows).toHaveLength(2);
      const ok = rows.find((row) => row.status === 'ok');
      expect(ok?.args).toEqual({ id: 'c1' });
      expect(ok?.error).toBeNull();
      const refused = rows.find((row) => row.status === 'refused');
      expect(refused?.error).toBe('unknown-tool');
      expect(refused?.tool).toBe('dropTable');
    });

    it('refuses a replayed insert of the same id', () => {
      expect(store.insertToolCall(toolCall())).toBe(true);
      expect(store.insertToolCall(toolCall())).toBe(false);
      expect(store.listToolCalls('session-1')).toHaveLength(1);
    });

    /*
     * A repeated key is two attempts, not an error state.
     *
     * The key is caller-chosen, so enforcing uniqueness in the table would let the call being
     * audited decide whether its own audit row lands — and the registry's promise is the opposite:
     * a hostile call cannot take the attempt record down with it. Both rows are kept, and the second
     * insert returns true because it really did write.
     */
    it('records a second attempt that repeats a key, instead of failing on it', () => {
      expect(store.insertToolCall(toolCall({ id: 'tc-a', idempotencyKey: 'k1' }))).toBe(true);
      expect(store.insertToolCall(toolCall({ id: 'tc-b', idempotencyKey: 'k1' }))).toBe(true);

      const rows = store.listToolCalls('session-1');
      expect(rows).toHaveLength(2);
      expect(rows.map((row) => row.idempotencyKey)).toEqual(['k1', 'k1']);
      // And a keyed refusal is recorded just as plainly as a keyed success.
      expect(
        store.insertToolCall(
          toolCall({ id: 'tc-c', idempotencyKey: 'k1', status: 'refused', error: 'unknown-tool' }),
        ),
      ).toBe(true);
      expect(store.listToolCalls('session-1')).toHaveLength(3);
    });

    it('redacts args on the way onto the disk, not on the way out of it', () => {
      const prose = 'Dear diary, today the learner wrote something only they should read. '.repeat(
        3,
      );
      store.insertToolCall(toolCall({ id: 'tc-redact', args: { note: prose, taskId: 'rbt-t1' } }));

      // Read the column raw: what is *stored* is what ADR 0001's discipline is about.
      const raw = (
        db.prepare('SELECT args FROM tool_calls WHERE id = ?;').get('tc-redact') as {
          args: string;
        }
      ).args;
      expect(raw).not.toContain('Dear diary');
      expect(raw).toContain('rbt-t1');
      expect(raw).toContain('[redacted');
      // And the row the inspector reads says the same thing the disk does.
      expect(store.listToolCalls('session-1').find((row) => row.id === 'tc-redact')?.args).toEqual({
        note: expect.stringMatching(/^\[redacted \d+ chars\]$/),
        taskId: 'rbt-t1',
      });
    });

    it('resolves a confirmed call to the event its proposal wrote, in one query', () => {
      // The envelope's own lifecycle: proposal → confirmed → executed, event id recorded on the row.
      store.insertAgentProposal({
        id: 'p-link',
        sessionId: 'session-1',
        kind: 'structural-write',
        payload: { op: 'demo' },
        proposedAt: T,
        expiresAt: '2026-09-25T12:05:00.000Z',
        proposalHash: 'hash-1',
        stateFingerprint: 'fp-1',
        idempotencyKey: 'k-link',
        createdBy: 'test-tool',
      });
      store.markAgentProposalConfirmed('p-link', T);
      store.markAgentProposalExecuted('p-link', 'evt-9', T);

      store.insertToolCall(toolCall({ id: 'tc-link', status: 'ok', confirmation: 'p-link' }));
      store.insertToolCall(
        toolCall({ id: 'tc-refused', tool: 'dropTable', status: 'refused', error: 'unknown-tool' }),
      );
      store.insertToolCall(toolCall({ id: 'tc-read' }));

      const rows = store.listToolCalls('session-1');
      expect(rows.find((row) => row.id === 'tc-link')?.eventId).toBe('evt-9');
      // A refusal links nowhere and says why instead; a read links nowhere because it wrote nothing.
      expect(rows.find((row) => row.id === 'tc-refused')?.eventId).toBeNull();
      expect(rows.find((row) => row.id === 'tc-refused')?.error).toBe('unknown-tool');
      expect(rows.find((row) => row.id === 'tc-read')?.eventId).toBeNull();
    });

    it('lists a session in one query — no per-row round trip for the inspector', () => {
      store.insertToolCall(toolCall({ id: 'tc-q1' }));
      store.insertToolCall(toolCall({ id: 'tc-q2' }));
      store.insertToolCall(toolCall({ id: 'tc-q3', sessionId: 'session-2' }));

      let prepares = 0;
      const counting = new Proxy(db, {
        get(target, property, receiver) {
          const value = Reflect.get(target, property, receiver);
          if (property === 'prepare' && typeof value === 'function') {
            return (...args: unknown[]) => {
              prepares += 1;
              return (value as (...inner: unknown[]) => unknown).apply(target, args);
            };
          }
          return typeof value === 'function'
            ? (...args: unknown[]) =>
                (value as (...inner: unknown[]) => unknown).apply(target, args)
            : value;
        },
      }) as SqlDatabase;
      const audited = new FocusLoopStore(counting);

      const rows = audited.listToolCalls('session-1');
      expect(rows).toHaveLength(2);
      expect(prepares).toBe(1);
    });

    it('keeps sessions apart and lists newest first', () => {
      store.insertToolCall(toolCall({ id: 'tc-1', at: '2026-01-01T00:01:00.000Z' }));
      store.insertToolCall(toolCall({ id: 'tc-2', at: '2026-01-01T00:02:00.000Z' }));
      store.insertToolCall(toolCall({ id: 'tc-3', sessionId: 'session-2' }));

      expect(store.listToolCalls('session-1').map((row) => row.id)).toEqual(['tc-2', 'tc-1']);
      expect(store.listToolCalls('session-2').map((row) => row.id)).toEqual(['tc-3']);
      expect(store.listToolCalls('session-3')).toEqual([]);
    });
  });
});
