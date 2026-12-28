import type {
  AdaptiveTaskDraft,
  Concept,
  Course,
  DomainMessageKey,
  Intervention,
  InterventionOutcome,
  AgentProposal,
  LearningCheckpoint,
  LearningEvent,
  LearningEventSource,
  LearningEventType,
  LearningSession,
  LearningState,
  MaterialDocument,
  MaterialFormat,
  MaterialSection,
  MaterialSource,
  MicroTask,
  MicroTaskKind,
  MoodEntry,
  Quiz,
  AgentMemorySourceCount,
  ExplanationPreferenceValue,
  InterventionPreferenceValue,
  LearnerPreference,
  LearnerPreferenceScope,
  ResumePreferenceValue,
  TaskSizePreferenceValue,
  EpisodicCleanupResult,
  ResumeCardTiming,
  ToolCall,
  ToolCallRecord,
} from '@focusloop/shared-types';
import { redactToolArgs } from '@focusloop/shared-types';
import { preferenceValueProblems } from '@focusloop/shared-types';
import type { StateEngineState } from '@focusloop/learning-state';
import { TOOL_REFUSAL_REASONS } from '@focusloop/shared-types';
import { migrate } from './migrations';
import { readFlag, readInt, readNullableInt, readNullableText, readText } from './row';
import type { SqlDatabase, SqlRow } from './sqlite-database';

export interface SessionRecord {
  readonly session: LearningSession;
  readonly engineState: StateEngineState;
}

function mapIntervention(row: SqlRow): Intervention {
  const answersRequestId = readNullableText(row, 'interventions', 'answers_request_id');
  return {
    id: readText(row, 'interventions', 'id'),
    sessionId: readText(row, 'interventions', 'session_id'),
    at: readText(row, 'interventions', 'at'),
    state: readText(row, 'interventions', 'state') as LearningState,
    action: readText(row, 'interventions', 'action') as Intervention['action'],
    reason: {
      key: readText(row, 'interventions', 'reason_key') as DomainMessageKey,
      params: parseJson<Record<string, string>>(
        readText(row, 'interventions', 'reason_params'),
        {},
      ),
    },
    shownAt: readText(row, 'interventions', 'shown_at'),
    // A null column and a row from before the column existed both mean "answers no request", which is
    // what an absent field means to the policy.
    ...(answersRequestId === null ? {} : { answersRequestId }),
  };
}

/** Proposal plus its audit outcome — what AG8's audit log needs. */
export interface StoredAgentProposal {
  readonly proposal: AgentProposal;
  readonly status: string;
  readonly confirmedAt: string | null;
  readonly executedAt: string | null;
  readonly eventId: string | null;
  readonly refusalReason: string | null;
}

function parseJsonArray(value: string): string[] {
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === 'string')
      : [];
  } catch {
    return [];
  }
}

function parseJson<T>(value: string, fallback: T): T {
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

/**
 * All SQL lives here. The UI never issues SQL: it goes through the IPC bridge to
 * these repositories.
 */
export class FocusLoopStore {
  /**
   * Whether this store has a usable connection.
   *
   * False from `close` until a replacement is opened and its schema is up, which is why `close` is idempotent
   * and why a failed replacement leaves the store reporting that it cannot be used rather than claiming a
   * handle nobody can read from.
   */
  private connected = true;

  constructor(private db: SqlDatabase) {}

  /** Idempotent. Safe to call on every boot. */
  initialize(): readonly string[] {
    return migrate(this.db);
  }

  /**
   * Moves the store onto a different connection, and brings the schema up on it.
   *
   * This exists for the delete-everything path. The store is built once and handed to the engine, which
   * hands it to everything else, so a deletion that replaced the store object would leave every holder
   * of it pointing at a closed database; deleting the file has to change the connection underneath the
   * object everybody already has. That is why `db` is not `readonly`. The caller owns the path — this
   * only ever owns the handle — so the replacement is opened by the caller and passed in here.
   */
  replaceDatabase(database: SqlDatabase): readonly string[] {
    this.db = database;
    /*
     * Closed until the schema is up on it. `connected` is a claim about whether this store can be used, and a
     * handle whose migrations failed is not one — reporting it as connected would be the same kind of lie as
     * reporting a deletion that did not happen.
     */
    this.connected = false;
    try {
      const applied = this.initialize();
      this.connected = true;
      return applied;
    } catch (error) {
      // The replacement cannot be used, so it is closed here rather than left open behind a flag that says
      // otherwise, and the caller is left to report the failure.
      database.close();
      throw error;
    }
  }

  // ---------------------------------------------------------------- courses

  saveCourse(
    course: Course,
    options: { source?: MaterialSource; materialId?: string; createdAt?: string } = {},
  ): void {
    const now = options.createdAt ?? new Date().toISOString();
    const run = this.db.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO courses (id, title, description, source, material_id, created_at)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             title = excluded.title,
             description = excluded.description,
             source = excluded.source,
             material_id = excluded.material_id;`,
        )
        .run(
          course.id,
          course.title,
          course.description,
          options.source ?? 'builtin',
          options.materialId ?? null,
          now,
        );

      this.db.prepare('DELETE FROM concepts WHERE course_id = ?;').run(course.id);
      this.db.prepare('DELETE FROM micro_tasks WHERE course_id = ?;').run(course.id);
      this.db.prepare('DELETE FROM quizzes WHERE course_id = ?;').run(course.id);

      const insertConcept = this.db.prepare(
        `INSERT INTO concepts (id, course_id, title, summary, key_points, position)
         VALUES (?, ?, ?, ?, ?, ?);`,
      );
      for (const concept of course.concepts) {
        insertConcept.run(
          concept.id,
          course.id,
          concept.title,
          concept.summary,
          JSON.stringify(concept.keyPoints),
          concept.order,
        );
      }

      const insertTask = this.db.prepare(
        `INSERT INTO micro_tasks (id, course_id, concept_id, title, instructions, kind, estimated_minutes, position)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?);`,
      );
      for (const task of course.microTasks) {
        insertTask.run(
          task.id,
          course.id,
          task.conceptId,
          task.title,
          task.instructions,
          task.kind,
          task.estimatedMinutes,
          task.order,
        );
      }

      const insertQuiz = this.db.prepare(
        `INSERT INTO quizzes (id, course_id, task_id, concept_id, question, options, answer_index, explanation)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?);`,
      );
      for (const quiz of course.quizzes) {
        insertQuiz.run(
          quiz.id,
          course.id,
          quiz.taskId,
          quiz.conceptId,
          quiz.question,
          JSON.stringify(quiz.options),
          quiz.answerIndex,
          quiz.explanation,
        );
      }
    });
    run();
  }

  listCourses(): Course[] {
    const rows = this.db
      .prepare(
        'SELECT id, title, description, source, created_at FROM courses ORDER BY created_at ASC, id ASC;',
      )
      .all();
    return rows.map((row) => this.hydrateCourse(row));
  }

  getCourse(courseId: string): Course | null {
    const row = this.db
      .prepare('SELECT id, title, description, source, created_at FROM courses WHERE id = ?;')
      .get(courseId);
    return row === undefined ? null : this.hydrateCourse(row);
  }

  countCourses(): number {
    const row = this.db.prepare('SELECT COUNT(*) AS total FROM courses;').get();
    if (row === undefined) throw new Error('courses COUNT returned no row');
    return readInt(row, 'courses', 'total');
  }

  private hydrateCourse(row: SqlRow): Course {
    const courseId = readText(row, 'courses', 'id');
    const conceptRows = this.db
      .prepare('SELECT * FROM concepts WHERE course_id = ? ORDER BY position ASC;')
      .all(courseId);
    const taskRows = this.db
      .prepare('SELECT * FROM micro_tasks WHERE course_id = ? ORDER BY position ASC;')
      .all(courseId);
    const quizRows = this.db.prepare('SELECT * FROM quizzes WHERE course_id = ?;').all(courseId);

    const concepts: Concept[] = conceptRows.map((concept) => ({
      id: readText(concept, 'concepts', 'id'),
      title: readText(concept, 'concepts', 'title'),
      summary: readText(concept, 'concepts', 'summary'),
      order: readInt(concept, 'concepts', 'position'),
      keyPoints: parseJsonArray(readText(concept, 'concepts', 'key_points')),
    }));

    const microTasks: MicroTask[] = taskRows.map((task) => ({
      id: readText(task, 'micro_tasks', 'id'),
      courseId: readText(task, 'micro_tasks', 'course_id'),
      conceptId: readText(task, 'micro_tasks', 'concept_id'),
      title: readText(task, 'micro_tasks', 'title'),
      instructions: readText(task, 'micro_tasks', 'instructions'),
      kind: readText(task, 'micro_tasks', 'kind') as MicroTaskKind,
      estimatedMinutes: readInt(task, 'micro_tasks', 'estimated_minutes'),
      order: readInt(task, 'micro_tasks', 'position'),
    }));

    const quizzes: Quiz[] = quizRows.map((quiz) => ({
      id: readText(quiz, 'quizzes', 'id'),
      taskId: readText(quiz, 'quizzes', 'task_id'),
      conceptId: readText(quiz, 'quizzes', 'concept_id'),
      question: readText(quiz, 'quizzes', 'question'),
      options: parseJsonArray(readText(quiz, 'quizzes', 'options')),
      answerIndex: readInt(quiz, 'quizzes', 'answer_index'),
      explanation: readText(quiz, 'quizzes', 'explanation'),
    }));

    return {
      id: courseId,
      title: readText(row, 'courses', 'title'),
      description: readText(row, 'courses', 'description'),
      concepts,
      microTasks,
      quizzes,
    };
  }

  // -------------------------------------------------------------- materials

  saveMaterial(document: MaterialDocument): boolean {
    const result = this.db
      .prepare(
        `INSERT INTO materials (id, title, format, source, content_hash, sections, warnings, imported_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(content_hash) DO NOTHING;`,
      )
      .run(
        document.id,
        document.title,
        document.format,
        document.source,
        document.contentHash,
        JSON.stringify(document.sections),
        JSON.stringify(document.warnings),
        document.importedAt,
      );
    return result.changes > 0;
  }

  getMaterialByHash(contentHash: string): MaterialDocument | null {
    const row = this.db.prepare('SELECT * FROM materials WHERE content_hash = ?;').get(contentHash);
    return row === undefined ? null : mapMaterial(row);
  }

  listMaterials(): MaterialDocument[] {
    const rows = this.db.prepare('SELECT * FROM materials ORDER BY imported_at DESC;').all();
    return rows.map(mapMaterial);
  }

  // --------------------------------------------------------------- sessions

  saveSession(record: SessionRecord): void {
    this.db
      .prepare(
        `INSERT INTO learning_sessions
           (id, course_id, started_at, ended_at, state, current_task_id, last_active_task_id, engine_state, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           ended_at = excluded.ended_at,
           state = excluded.state,
           current_task_id = excluded.current_task_id,
           last_active_task_id = excluded.last_active_task_id,
           engine_state = excluded.engine_state,
           updated_at = excluded.updated_at;`,
      )
      .run(
        record.session.id,
        record.session.courseId,
        record.session.startedAt,
        record.session.endedAt ?? null,
        record.session.state,
        record.session.currentTaskId ?? null,
        record.session.lastActiveTaskId ?? null,
        JSON.stringify(record.engineState),
        record.session.updatedAt,
      );
  }

  getSession(sessionId: string): SessionRecord | null {
    const row = this.db.prepare('SELECT * FROM learning_sessions WHERE id = ?;').get(sessionId);
    return row === undefined ? null : mapSession(row);
  }

  getLatestSession(): SessionRecord | null {
    const row = this.db
      .prepare('SELECT * FROM learning_sessions ORDER BY started_at DESC, id DESC LIMIT 1;')
      .get();
    return row === undefined ? null : mapSession(row);
  }

  getActiveSession(): SessionRecord | null {
    const row = this.db
      .prepare(
        'SELECT * FROM learning_sessions WHERE ended_at IS NULL ORDER BY started_at DESC, id DESC LIMIT 1;',
      )
      .get();
    return row === undefined ? null : mapSession(row);
  }

  listSessions(): SessionRecord[] {
    const rows = this.db.prepare('SELECT * FROM learning_sessions ORDER BY started_at DESC;').all();
    return rows.map(mapSession);
  }

  // ----------------------------------------------------------------- events

  /** Returns false when the event id already exists (duplicate protection). */
  appendEvent(event: LearningEvent): boolean {
    const result = this.db
      .prepare(
        `INSERT INTO learning_events (id, session_id, type, source, at, payload)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO NOTHING;`,
      )
      .run(
        event.id,
        event.sessionId,
        event.type,
        event.source,
        event.at,
        JSON.stringify(event.payload ?? {}),
      );
    return result.changes > 0;
  }

  listEvents(sessionId: string, limit = 500): LearningEvent[] {
    const rows = this.db
      .prepare(
        'SELECT * FROM learning_events WHERE session_id = ? ORDER BY at ASC, rowid ASC LIMIT ?;',
      )
      .all(sessionId, limit);
    return rows.map(mapEvent);
  }

  countEvents(sessionId: string, type?: LearningEventType): number {
    const row =
      type === undefined
        ? this.db
            .prepare('SELECT COUNT(*) AS total FROM learning_events WHERE session_id = ?;')
            .get(sessionId)
        : this.db
            .prepare(
              'SELECT COUNT(*) AS total FROM learning_events WHERE session_id = ? AND type = ?;',
            )
            .get(sessionId, type);
    if (row === undefined) throw new Error('learning_events COUNT returned no row');
    return readInt(row, 'learning_events', 'total');
  }

  // ------------------------------------------------------------ checkpoints

  saveCheckpoint(checkpoint: LearningCheckpoint): void {
    this.db
      .prepare(
        `INSERT INTO checkpoints
           (id, session_id, concept_id, concept_title, goal, mastered, unresolved,
            current_task_id, current_task_title, current_step, friction_state,
            next_action_key, next_action_params, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO NOTHING;`,
      )
      .run(
        checkpoint.id,
        checkpoint.sessionId,
        checkpoint.conceptId,
        checkpoint.conceptTitle,
        checkpoint.goal,
        JSON.stringify(checkpoint.mastered),
        JSON.stringify(checkpoint.unresolved),
        checkpoint.currentTaskId,
        checkpoint.currentTaskTitle,
        checkpoint.courseStep,
        checkpoint.frictionState,
        checkpoint.nextBestAction.key,
        JSON.stringify(checkpoint.nextBestAction.params),
        checkpoint.createdAt,
      );
  }

  getLatestCheckpoint(sessionId: string): LearningCheckpoint | null {
    const row = this.db
      .prepare(
        'SELECT * FROM checkpoints WHERE session_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1;',
      )
      .get(sessionId);
    return row === undefined ? null : mapCheckpoint(row);
  }

  getCheckpoint(checkpointId: string): LearningCheckpoint | null {
    const row = this.db.prepare('SELECT * FROM checkpoints WHERE id = ?;').get(checkpointId);
    return row === undefined ? null : mapCheckpoint(row);
  }

  listCheckpoints(sessionId: string): LearningCheckpoint[] {
    const rows = this.db
      .prepare('SELECT * FROM checkpoints WHERE session_id = ? ORDER BY created_at ASC;')
      .all(sessionId);
    return rows.map(mapCheckpoint);
  }

  // ------------------------------------------------------- interventions/outcomes

  saveIntervention(intervention: Intervention): void {
    this.db
      .prepare(
        `INSERT INTO interventions
           (id, session_id, at, state, action, reason_key, reason_params, shown_at,
            answers_request_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO NOTHING;`,
      )
      .run(
        intervention.id,
        intervention.sessionId,
        intervention.at,
        intervention.state,
        intervention.action,
        intervention.reason.key,
        JSON.stringify(intervention.reason.params),
        intervention.shownAt,
        intervention.answersRequestId ?? null,
      );
  }

  getIntervention(interventionId: string): Intervention | null {
    const row = this.db.prepare('SELECT * FROM interventions WHERE id = ?;').get(interventionId);
    return row === undefined ? null : mapIntervention(row);
  }

  listInterventions(sessionId: string): Intervention[] {
    const rows = this.db
      .prepare('SELECT * FROM interventions WHERE session_id = ? ORDER BY at ASC;')
      .all(sessionId);
    return rows.map(mapIntervention);
  }

  saveOutcome(outcome: InterventionOutcome): void {
    const existing = this.getOutcomeByIntervention(outcome.interventionId);
    if (existing === null) {
      this.db
        .prepare(
          `INSERT INTO outcomes
           (id, intervention_id, session_id, at, state, action, accepted, dismissed,
            task_completed, resume_latency_ms, quiz_outcome, accepted_at, dismissed_at, continued_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO NOTHING;`,
        )
        .run(
          outcome.id,
          outcome.interventionId,
          outcome.sessionId,
          outcome.at,
          outcome.state,
          outcome.action,
          outcome.accepted ? 1 : 0,
          outcome.dismissed ? 1 : 0,
          outcome.taskCompleted ? 1 : 0,
          outcome.resumeLatencyMs,
          outcome.quizOutcome,
          outcome.acceptedAt ?? null,
          outcome.dismissedAt ?? null,
          outcome.continuedAt ?? null,
        );
      return;
    }
    if ((existing.accepted && outcome.dismissed) || (existing.dismissed && outcome.accepted))
      return;
    this.db
      .prepare(
        `UPDATE outcomes SET accepted = ?, dismissed = ?, task_completed = ?,
         resume_latency_ms = COALESCE(resume_latency_ms, ?), quiz_outcome = COALESCE(quiz_outcome, ?),
         accepted_at = COALESCE(accepted_at, ?), dismissed_at = COALESCE(dismissed_at, ?),
         continued_at = COALESCE(continued_at, ?)
       WHERE id = (SELECT id FROM outcomes WHERE intervention_id = ? ORDER BY at, rowid LIMIT 1);`,
      )
      .run(
        existing.accepted || outcome.accepted ? 1 : 0,
        existing.dismissed || outcome.dismissed ? 1 : 0,
        existing.taskCompleted || outcome.taskCompleted ? 1 : 0,
        outcome.resumeLatencyMs,
        outcome.quizOutcome,
        outcome.acceptedAt ?? null,
        outcome.dismissedAt ?? null,
        outcome.continuedAt ?? null,
        outcome.interventionId,
      );
  }

  getOutcomeByIntervention(interventionId: string): InterventionOutcome | null {
    const row = this.db
      .prepare('SELECT * FROM outcomes WHERE intervention_id = ? ORDER BY at, rowid LIMIT 1;')
      .get(interventionId);
    return row === undefined ? null : mapOutcome(row);
  }

  listOutcomes(sessionId: string): InterventionOutcome[] {
    const rows = this.db
      .prepare('SELECT * FROM outcomes WHERE session_id = ? ORDER BY at ASC;')
      .all(sessionId);
    return rows.map(mapOutcome);
  }

  // ------------------------------------------------------------ resume cards

  saveResumeShown(checkpointId: string, sessionId: string, shownAt: string): void {
    this.db
      .prepare(
        `INSERT INTO resume_cards (checkpoint_id, session_id, shown_at, accepted_at, dismissed_at, resume_latency_ms)
         VALUES (?, ?, ?, NULL, NULL, NULL)
         ON CONFLICT(checkpoint_id) DO UPDATE SET shown_at = excluded.shown_at;`,
      )
      .run(checkpointId, sessionId, shownAt);
  }

  getResumeTiming(checkpointId: string): ResumeCardTiming | null {
    const row = this.db
      .prepare('SELECT * FROM resume_cards WHERE checkpoint_id = ?;')
      .get(checkpointId);
    if (row === undefined) return null;
    return mapResumeTiming(row);
  }

  listResumeTimings(sessionId: string): ResumeCardTiming[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM resume_cards
         WHERE session_id = ?
         ORDER BY shown_at ASC, checkpoint_id ASC;`,
      )
      .all(sessionId);
    return rows.map(mapResumeTiming);
  }

  markResumeDecided(
    checkpointId: string,
    decision: 'accepted' | 'dismissed',
    at: string,
  ): ResumeCardTiming | null {
    const current = this.getResumeTiming(checkpointId);
    if (current === null) return null;
    const latencyMs = Date.parse(at) - Date.parse(current.shownAt);
    const resumeLatencyMs = Number.isFinite(latencyMs) && latencyMs >= 0 ? latencyMs : null;

    this.db
      .prepare(
        decision === 'accepted'
          ? `UPDATE resume_cards
               SET accepted_at = ?, dismissed_at = NULL, resume_latency_ms = ?
             WHERE checkpoint_id = ?;`
          : `UPDATE resume_cards
               SET dismissed_at = ?, accepted_at = NULL, resume_latency_ms = NULL
             WHERE checkpoint_id = ?;`,
      )
      .run(...(decision === 'accepted' ? [at, resumeLatencyMs, checkpointId] : [at, checkpointId]));

    return this.getResumeTiming(checkpointId);
  }

  // ------------------------------------------------------- agent memory clear

  /**
   * Physically deletes episodic rows for one session (ADR 0001).
   *
   * Interventions/outcomes first (FK-shaped joins), then checkpoints → resume_cards,
   * then events and proposals. The session row and course catalog are left alone.
   */
  clearSessionEpisodic(sessionId: string): void {
    const run = this.db.transaction(() => {
      this.db
        .prepare(
          `DELETE FROM outcomes WHERE session_id = ? OR intervention_id IN
             (SELECT id FROM interventions WHERE session_id = ?);`,
        )
        .run(sessionId, sessionId);
      this.db.prepare('DELETE FROM interventions WHERE session_id = ?;').run(sessionId);
      /*
       * By `session_id`, not through the checkpoint join. `resume_cards` carries the session id itself,
       * and a card whose checkpoint row is already gone would survive a join-based delete — leaving
       * "cleared" data behind for exactly the rows nobody would think to look at.
       */
      this.db.prepare('DELETE FROM resume_cards WHERE session_id = ?;').run(sessionId);
      this.db.prepare('DELETE FROM checkpoints WHERE session_id = ?;').run(sessionId);
      this.db.prepare('DELETE FROM learning_events WHERE session_id = ?;').run(sessionId);
      /*
       * `agent_proposals` too. Its payload is built from the learner's own context, so a surviving row
       * is cleared content that `getAgentProposal` still hands back. The table landed after this ADR was
       * written and the delete did not cover it. A pending proposal dies with the context it was computed
       * against, which is the point: confirming it afterwards would apply a write to a world that is gone.
       */
      this.db.prepare('DELETE FROM agent_proposals WHERE session_id = ?;').run(sessionId);
    });
    run();
  }

  /**
   * Per-source counts and newest timestamps for one session's episodic memory (AG7.5).
   *
   * One UNION over exactly the tables `clearSessionEpisodic` deletes — the panel must count what a
   * clear would remove, not a neighbouring set that happens to be queryable. The preference row is
   * answered as zero until #214 builds its table: a missing table is "nothing remembered", and a
   * failure there must not take the whole inspection down with it.
   */
  agentMemoryCounts(sessionId: string): readonly AgentMemorySourceCount[] {
    const rows = this.db
      .prepare(
        `SELECT 'learning_events' AS source, COUNT(*) AS total, MAX(at) AS latest
           FROM learning_events WHERE session_id = ?
         UNION ALL
           SELECT 'checkpoints', COUNT(*), MAX(created_at) FROM checkpoints WHERE session_id = ?
         UNION ALL
           SELECT 'interventions', COUNT(*), MAX(at) FROM interventions WHERE session_id = ?
         UNION ALL
           SELECT 'outcomes', COUNT(*), MAX(at) FROM outcomes WHERE session_id = ?
         UNION ALL
           SELECT 'resume_cards', COUNT(*), MAX(shown_at) FROM resume_cards WHERE session_id = ?
         UNION ALL
           SELECT 'agent_proposals', COUNT(*), MAX(proposed_at) FROM agent_proposals WHERE session_id = ?;`,
      )
      .all(sessionId, sessionId, sessionId, sessionId, sessionId, sessionId) as readonly SqlRow[];

    const counts: AgentMemorySourceCount[] = rows.map((row) => ({
      source: readText(row, 'memory', 'source') as AgentMemorySourceCount['source'],
      count: readInt(row, 'memory', 'total'),
      latestAt: readNullableText(row, 'memory', 'latest'),
    }));

    // Assigned on both paths: the query answers, and the catch answers for a store whose migrations
    // have not run — absent stays a count of zero rather than taking the whole inspection down.
    let preferenceCount: number;
    let preferenceLatest: string | null;
    try {
      const row = this.db
        .prepare(
          'SELECT COUNT(*) AS total, MAX(created_at) AS latest FROM learner_preferences WHERE session_id = ?;',
        )
        .get(sessionId) as { total: number; latest: string | null } | undefined;
      preferenceCount = row?.total ?? 0;
      preferenceLatest = row?.latest ?? null;
    } catch {
      preferenceCount = 0;
      preferenceLatest = null;
    }
    counts.push({
      source: 'learner_preferences',
      count: preferenceCount,
      latestAt: preferenceLatest,
    });
    return counts;
  }

  /**
   * Newest-first episodic items for one session — source and timestamp, nothing else (AG7.5/AG7.3).
   *
   * The same six tables as the counts, the same reason: what the panel offers to clear is what this
   * lists. `since`/`until` bound the window the caller asked for; callers pass `limit + 1` to tell
   * "exactly this many" from "this many and more". Timestamps compare as strings because they are
   * ISO-8601 UTC — lexicographic order is chronological order, the same property every other read
   * of these columns already leans on. An absent bound is SQL's `NULL`, and `NULL >= x` is unknown
   * rather than true — which reads as "no bound on that side", not as "everything is out".
   */
  listEpisodicMemory(
    sessionId: string,
    options: { readonly limit: number; readonly since?: string; readonly until?: string },
  ): readonly { source: string; at: string }[] {
    const { limit, since, until } = options;
    const rows = this.db
      .prepare(
        `SELECT source, at FROM (
           SELECT 'learning_events' AS source, at AS at FROM learning_events WHERE session_id = ?
           UNION ALL SELECT 'checkpoints', created_at FROM checkpoints WHERE session_id = ?
           UNION ALL SELECT 'interventions', at FROM interventions WHERE session_id = ?
           UNION ALL SELECT 'outcomes', at FROM outcomes WHERE session_id = ?
           UNION ALL SELECT 'resume_cards', shown_at FROM resume_cards WHERE session_id = ?
           UNION ALL SELECT 'agent_proposals', proposed_at FROM agent_proposals WHERE session_id = ?
         )
         WHERE (? IS NULL OR at >= ?) AND (? IS NULL OR at <= ?)
         ORDER BY at DESC LIMIT ?;`,
      )
      .all(
        sessionId,
        sessionId,
        sessionId,
        sessionId,
        sessionId,
        sessionId,
        since ?? null,
        since ?? null,
        until ?? null,
        until ?? null,
        limit,
      ) as readonly SqlRow[];
    return rows.map((row) => ({
      source: readText(row, 'memory', 'source'),
      at: readText(row, 'memory', 'at'),
    }));
  }

  // --------------------------------------------------------- learner preferences (AG7.4/7.6)

  /**
   * Stores one preference. Returns false when the id exists (one id, one row).
   *
   * Evidence is validated here rather than trusted from the type: an inference without a window and
   * a sample is not representable in `shared-types`, and this is the same rule enforced for callers
   * that arrive without the compiler — the schema cannot carry an unbacked claim (AG7.4).
   */
  insertLearnerPreference(preference: LearnerPreference): boolean {
    // SAFETY: this is a validation view, not a trusted evidence value. Every field is checked
    // below before insertion, including callers that arrived without the typed evidence contract.
    const evidence = preference.evidence as unknown as Record<string, unknown> | undefined;
    const start =
      typeof evidence?.['windowStart'] === 'string'
        ? Date.parse(evidence['windowStart'])
        : Number.NaN;
    const end =
      typeof evidence?.['windowEnd'] === 'string' ? Date.parse(evidence['windowEnd']) : Number.NaN;
    const sampleSize = evidence?.['sampleSize'];
    const validWindow = Number.isFinite(start) && Number.isFinite(end) && end >= start;
    const validSample =
      typeof sampleSize === 'number' && Number.isInteger(sampleSize) && sampleSize > 0;
    if (!validWindow || !validSample) {
      throw new RangeError(
        'LearnerPreference evidence must be a time window and a positive integer sample size',
      );
    }
    // The scope's vocabulary, enforced for callers the compiler never saw — the typed union in
    // `shared-types` is the same rule, written where an IPC boundary or a future derivation cannot
    // skip it (AG6.1).
    const valueProblems = preferenceValueProblems(preference.scope, preference.value);
    if (valueProblems.length > 0) {
      throw new RangeError(
        `LearnerPreference value is outside its scope vocabulary: ${valueProblems.join('; ')}`,
      );
    }

    const exists = this.db
      .prepare('SELECT 1 FROM learner_preferences WHERE id = ?;')
      .get(preference.id);
    if (exists !== undefined) return false;
    const result = this.db
      .prepare(
        `INSERT INTO learner_preferences
           (id, session_id, scope, value, evidence_window_start, evidence_window_end,
            evidence_sample_size, source, confirmed_at, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
      )
      .run(
        preference.id,
        preference.sessionId,
        preference.scope,
        JSON.stringify(preference.value),
        preference.evidence.windowStart,
        preference.evidence.windowEnd,
        preference.evidence.sampleSize,
        preference.source,
        preference.confirmedAt,
        preference.expiresAt,
        preference.createdAt,
      );
    return result.changes > 0;
  }

  /** A session's preferences, newest first — content the learner reads back, not opaque rows. */
  listLearnerPreferences(sessionId: string): readonly LearnerPreference[] {
    const rows = this.db
      .prepare(
        'SELECT * FROM learner_preferences WHERE session_id = ? ORDER BY created_at DESC, id DESC;',
      )
      .all(sessionId) as readonly SqlRow[];
    return rows.map(mapLearnerPreference);
  }

  getLearnerPreference(id: string): LearnerPreference | null {
    const row = this.db.prepare('SELECT * FROM learner_preferences WHERE id = ?;').get(id);
    return row === undefined ? null : mapLearnerPreference(row as SqlRow);
  }

  /**
   * Deletes one preference **for the session that owns it**, and writes the opaque audit in the
   * same transaction. Returns false for another session's row (0 rows, no throw) and for an id that
   * is already gone — both are completed no-ops, which is what makes the delete idempotent.
   */
  deleteLearnerPreference(
    id: string,
    sessionId: string,
    deletedAt: string,
    actor: string,
  ): boolean {
    const run = this.db.transaction(() => {
      const deleted = this.db
        .prepare('DELETE FROM learner_preferences WHERE id = ? AND session_id = ?;')
        .run(id, sessionId);
      if (deleted.changes === 0) return false;
      // AG6.7 adds confirmation snapshots. Forget must remove those copies too, not just the
      // final row (ADR 0001). Keep the opaque decision key/status for replay and declined memory.
      // The stored preference's id IS the session-scoped proposal decision key.
      this.db
        .prepare(
          `UPDATE learning_events
        SET payload = json_remove(payload, '$.proposal.payload.preference')
        WHERE session_id = ? AND type = 'AGENT_PROPOSAL_PROPOSED'
          AND json_extract(payload, '$.proposal.idempotencyKey') = ?`,
        )
        .run(sessionId, id);
      this.db
        .prepare(
          `UPDATE agent_proposals
        SET payload = json_remove(payload, '$.preference')
        WHERE session_id = ? AND idempotency_key = ?`,
        )
        .run(sessionId, id);
      this.db
        .prepare(
          `INSERT INTO learner_preference_deletions (preference_id, session_id, deleted_at, actor)
           VALUES (?, ?, ?, ?);`,
        )
        .run(id, sessionId, deletedAt, actor);
      return true;
    });
    return run();
  }

  /**
   * Removes episodic rows past a cutoff, across sessions, sparing one — the running one (AG7.3).
   *
   * One transaction: the affected sessions are read first (the audit names them), the six tables
   * are cut, and an audit row is written **only if something was removed** — a cleanup that deleted
   * nothing did not happen, which is what makes a second run a no-op rather than a growing pile of
   * empty reports. Course tables and session catalog rows are never in the statements' reach.
   */
  cleanupEpisodicMemory(options: {
    readonly auditId: string;
    readonly cutoffAt: string;
    readonly clearedAt: string;
    readonly actor: string;
    readonly excludeSessionId: string;
  }): EpisodicCleanupResult {
    const { auditId, cutoffAt, clearedAt, actor, excludeSessionId } = options;
    const run = this.db.transaction((): EpisodicCleanupResult => {
      const affected = this.db
        .prepare(
          `SELECT DISTINCT session_id FROM (
             SELECT session_id FROM learning_events WHERE at < ? AND session_id <> ?
             UNION ALL
             SELECT session_id FROM checkpoints WHERE created_at < ? AND session_id <> ?
             UNION ALL
             SELECT session_id FROM interventions WHERE at < ? AND session_id <> ?
             UNION ALL
             SELECT session_id FROM outcomes WHERE at < ? AND session_id <> ?
             UNION ALL
             SELECT session_id FROM resume_cards WHERE shown_at < ? AND session_id <> ?
             UNION ALL
             SELECT session_id FROM agent_proposals WHERE proposed_at < ? AND session_id <> ?
           );`,
        )
        .all(
          cutoffAt,
          excludeSessionId,
          cutoffAt,
          excludeSessionId,
          cutoffAt,
          excludeSessionId,
          cutoffAt,
          excludeSessionId,
          cutoffAt,
          excludeSessionId,
          cutoffAt,
          excludeSessionId,
        ) as readonly SqlRow[];
      const sessionIds = affected.map((row) => readText(row, 'cleanup', 'session_id'));
      if (sessionIds.length === 0) {
        return { cutoffAt, clearedCount: 0, sessionIds: [] };
      }

      let clearedCount = 0;
      // Literal statements rather than interpolated table/column names: same six cuts, and the
      // only variables reach SQLite as bound parameters.
      const statements: readonly string[] = [
        'DELETE FROM learning_events WHERE at < ? AND session_id <> ?;',
        'DELETE FROM checkpoints WHERE created_at < ? AND session_id <> ?;',
        'DELETE FROM interventions WHERE at < ? AND session_id <> ?;',
        'DELETE FROM outcomes WHERE at < ? AND session_id <> ?;',
        'DELETE FROM resume_cards WHERE shown_at < ? AND session_id <> ?;',
        'DELETE FROM agent_proposals WHERE proposed_at < ? AND session_id <> ?;',
      ];
      for (const statement of statements) {
        const deleted = this.db.prepare(statement).run(cutoffAt, excludeSessionId);
        clearedCount += Number(deleted.changes);
      }

      this.db
        .prepare(
          `INSERT INTO episodic_memory_cleanups
             (id, cutoff_at, cleared_at, actor, session_ids, cleared_count)
           VALUES (?, ?, ?, ?, ?, ?);`,
        )
        .run(auditId, cutoffAt, clearedAt, actor, JSON.stringify(sessionIds), clearedCount);

      return { cutoffAt, clearedCount, sessionIds };
    });
    return run();
  }

  /** The opaque deletion audit: ids, times, actor — never the preference that was removed. */
  listPreferenceDeletions(
    sessionId: string,
  ): readonly { preferenceId: string; deletedAt: string; actor: string }[] {
    const rows = this.db
      .prepare(
        'SELECT * FROM learner_preference_deletions WHERE session_id = ? ORDER BY deleted_at DESC;',
      )
      .all(sessionId) as readonly SqlRow[];
    return rows.map((row) => ({
      preferenceId: readText(row, 'learner_preference_deletions', 'preference_id'),
      deletedAt: readText(row, 'learner_preference_deletions', 'deleted_at'),
      actor: readText(row, 'learner_preference_deletions', 'actor'),
    }));
  }

  /**
   * Executed task rewrites for one session: when, and at what size the task became (AG6.2).
   *
   * Parsed in JS rather than through `json_extract` — the payload is a document we already wrote,
   * and reading it with the same JSON parser the rest of the store uses keeps one definition of
   * "what a rewrite looks like". Rows whose payload is not a rewrite (generic proposals, tool
   * calls) are simply not this method's business.
   */
  listExecutedTaskRewrites(
    sessionId: string,
  ): readonly { readonly executedAt: string; readonly minutes: number }[] {
    const rows = this.db
      .prepare(
        `SELECT executed_at, payload FROM agent_proposals
          WHERE session_id = ? AND status = 'executed' AND executed_at IS NOT NULL
          ORDER BY executed_at ASC;`,
      )
      .all(sessionId) as readonly SqlRow[];
    const rewrites: { executedAt: string; minutes: number }[] = [];
    for (const row of rows) {
      const payload = parseJson<Record<string, unknown>>(
        readText(row, 'agent_proposals', 'payload'),
        {},
      );
      const rewrite = payload['rewrite'];
      if (typeof rewrite !== 'object' || rewrite === null) continue;
      const minutes = (rewrite as Record<string, unknown>)['estimatedMinutes'];
      if (typeof minutes !== 'number' || !Number.isFinite(minutes)) continue;
      rewrites.push({
        executedAt: readText(row, 'agent_proposals', 'executed_at'),
        minutes,
      });
    }
    return rewrites;
  }

  /** The windowed-cleanup audit, newest first: when the line was drawn, what it removed. */
  listEpisodicCleanups(): readonly {
    id: string;
    cutoffAt: string;
    clearedAt: string;
    actor: string;
    sessionIds: readonly string[];
    clearedCount: number;
  }[] {
    const rows = this.db
      .prepare('SELECT * FROM episodic_memory_cleanups ORDER BY cleared_at DESC, id DESC;')
      .all() as readonly SqlRow[];
    return rows.map((row) => ({
      id: readText(row, 'episodic_memory_cleanups', 'id'),
      cutoffAt: readText(row, 'episodic_memory_cleanups', 'cutoff_at'),
      clearedAt: readText(row, 'episodic_memory_cleanups', 'cleared_at'),
      actor: readText(row, 'episodic_memory_cleanups', 'actor'),
      sessionIds: parseJson<readonly string[]>(
        readText(row, 'episodic_memory_cleanups', 'session_ids'),
        [],
      ),
      clearedCount: readInt(row, 'episodic_memory_cleanups', 'cleared_count'),
    }));
  }

  /** Records an opaque clear (no content). Returns false if already recorded. */
  recordAgentMemoryClear(sessionId: string, clearedAt: string, actor: string): boolean {
    const result = this.db
      .prepare(
        `INSERT INTO agent_memory_clears (session_id, cleared_at, actor)
         VALUES (?, ?, ?)
         ON CONFLICT(session_id) DO NOTHING;`,
      )
      .run(sessionId, clearedAt, actor);
    return result.changes > 0;
  }

  getAgentMemoryClear(sessionId: string): {
    sessionId: string;
    clearedAt: string;
    actor: string;
  } | null {
    const row = this.db
      .prepare(
        'SELECT session_id, cleared_at, actor FROM agent_memory_clears WHERE session_id = ?;',
      )
      .get(sessionId) as { session_id: string; cleared_at: string; actor: string } | undefined;
    if (row === undefined) return null;
    return { sessionId: row.session_id, clearedAt: row.cleared_at, actor: row.actor };
  }

  // --------------------------------------------------------- tool calls (AG8.1)

  /**
   * Inserts one tool-call attempt — success or refusal, the attempt is the record.
   * Returns false when the id already exists (hostile replay of the same insert).
   *
   * The id is the only key this de-duplicates on. `idempotencyKey` is caller-chosen and is
   * *recorded* rather than enforced (see migration 0007): making it unique would let a repeated
   * key fail the insert, and an audit whose job is to hold every attempt — including the hostile
   * ones — must not be abortable by the call it is recording. A write tool that needs "run once"
   * gets it from the proposal envelope, not from this table.
   *
   * Args are redacted **here**, not on read: the discipline that matters is what is on the disk,
   * so learner prose never reaches the table and there is no raw copy to leak from a future query.
   */
  insertToolCall(call: ToolCall): boolean {
    const exists = this.db.prepare('SELECT 1 FROM tool_calls WHERE id = ?;').get(call.id);
    if (exists !== undefined) return false;
    const result = this.db
      .prepare(
        `INSERT INTO tool_calls
           (id, session_id, tool, args, status, confirmation, error, idempotency_key, at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?);`,
      )
      .run(
        call.id,
        call.sessionId,
        call.tool,
        JSON.stringify(redactToolArgs(call.args)),
        call.status,
        call.confirmation,
        call.error,
        call.idempotencyKey,
        call.at,
      );
    return result.changes > 0;
  }

  /**
   * A session's attempts, newest first, each resolved to the domain event it produced — in **one**
   * query (AG8.8): the join to `agent_proposals.event_id` is what keeps the inspector from a
   * per-row round trip. A read or a refusal joins nothing and carries `eventId: null`, which is the
   * honest answer: reads write no events and refusals write no change.
   */
  listToolCalls(sessionId: string): readonly ToolCallRecord[] {
    const rows = this.db
      .prepare(
        `SELECT t.*, p.event_id AS proposal_event_id
           FROM tool_calls t
           LEFT JOIN agent_proposals p ON p.id = t.confirmation
          WHERE t.session_id = ?
          ORDER BY t.at DESC, t.id DESC;`,
      )
      .all(sessionId) as readonly SqlRow[];
    return rows.map((row) => ({
      id: readText(row, 'tool_calls', 'id'),
      sessionId: readText(row, 'tool_calls', 'session_id'),
      tool: readText(row, 'tool_calls', 'tool'),
      args: parseToolArgs(readText(row, 'tool_calls', 'args')),
      status: readText(row, 'tool_calls', 'status') === 'ok' ? 'ok' : 'refused',
      confirmation: readNullableText(row, 'tool_calls', 'confirmation'),
      error: readRefusalReason(row),
      at: readText(row, 'tool_calls', 'at'),
      idempotencyKey: readNullableText(row, 'tool_calls', 'idempotency_key'),
      eventId: readNullableText(row, 'tool_calls', 'proposal_event_id'),
    }));
  }

  // --------------------------------------------------------- agent proposals

  /**
   * Inserts a proposal. Returns false when the id or idempotency key already
   * exists (hostile replay of the same insert).
   */
  insertAgentProposal(proposal: AgentProposal): boolean {
    const exists = this.db
      .prepare('SELECT 1 FROM agent_proposals WHERE id = ? OR idempotency_key = ?;')
      .get(proposal.id, proposal.idempotencyKey);
    if (exists !== undefined) return false;
    const result = this.db
      .prepare(
        `INSERT INTO agent_proposals
           (id, session_id, kind, payload, proposed_at, expires_at, proposal_hash,
            state_fingerprint, idempotency_key, created_by, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'proposed');`,
      )
      .run(
        proposal.id,
        proposal.sessionId,
        proposal.kind,
        JSON.stringify(proposal.payload),
        proposal.proposedAt,
        proposal.expiresAt,
        proposal.proposalHash,
        proposal.stateFingerprint,
        proposal.idempotencyKey,
        proposal.createdBy,
      );
    return result.changes > 0;
  }

  getAgentProposal(proposalId: string): StoredAgentProposal | null {
    const row = this.db.prepare('SELECT * FROM agent_proposals WHERE id = ?;').get(proposalId);
    return row === undefined ? null : mapAgentProposal(row);
  }

  getAgentProposalByIdempotencyKey(key: string): StoredAgentProposal | null {
    const row = this.db
      .prepare('SELECT * FROM agent_proposals WHERE idempotency_key = ?;')
      .get(key);
    return row === undefined ? null : mapAgentProposal(row);
  }

  /** Conditional update: only advances proposed → confirmed. Returns false if the row was not in that state. */
  markAgentProposalConfirmed(proposalId: string, at: string): boolean {
    const result = this.db
      .prepare(
        `UPDATE agent_proposals
           SET status = 'confirmed', confirmed_at = ?
         WHERE id = ? AND status = 'proposed';`,
      )
      .run(at, proposalId);
    return result.changes > 0;
  }

  markAgentProposalRefused(proposalId: string, reason: string, at: string): boolean {
    const result = this.db
      .prepare(
        `UPDATE agent_proposals
           SET status = 'refused', refusal_reason = ?, confirmed_at = ?
         WHERE id = ? AND status IN ('proposed', 'confirmed');`,
      )
      .run(reason, at, proposalId);
    return result.changes > 0;
  }

  /**
   * Conditional update: only advances confirmed → executed.
   * Returns false when already executed — the idempotent second execute.
   */
  markAgentProposalExecuted(proposalId: string, eventId: string, at: string): boolean {
    const result = this.db
      .prepare(
        `UPDATE agent_proposals
           SET status = 'executed', executed_at = ?, event_id = ?
         WHERE id = ? AND status = 'confirmed' AND executed_at IS NULL;`,
      )
      .run(at, eventId, proposalId);
    return result.changes > 0;
  }

  // ----------------------------------------------------------------- misc

  // ----------------------------------------------------------------- mood

  /** Upserts the day's check-in. One answer per day, replaced rather than appended. */
  saveMoodEntry(entry: MoodEntry): void {
    this.db
      .prepare(
        `INSERT INTO mood_entries (date, mood, note, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(date) DO UPDATE SET mood = excluded.mood, note = excluded.note,
           updated_at = excluded.updated_at;`,
      )
      .run(entry.date, entry.mood, entry.note, entry.updatedAt);
  }

  getMoodEntry(date: string): MoodEntry | null {
    const row = this.db.prepare('SELECT * FROM mood_entries WHERE date = ?;').get(date) as
      SqlRow | undefined;
    return row === undefined ? null : mapMoodEntry(row);
  }

  /** Newest day first, so a history reads top-down the way a log does. */
  listMoodEntries(limit = 30): MoodEntry[] {
    const rows = this.db
      .prepare('SELECT * FROM mood_entries ORDER BY date DESC LIMIT ?;')
      .all(Math.max(0, Math.floor(limit))) as SqlRow[];
    return rows.map(mapMoodEntry);
  }

  saveShrink(draft: AdaptiveTaskDraft, fingerprint: string): void {
    this.db
      .prepare('INSERT INTO session_shrinks (session_id, fingerprint, draft) VALUES (?, ?, ?)')
      .run(draft.sessionId, fingerprint, JSON.stringify(draft));
  }

  listShrinks(sessionId: string) {
    const rows = this.db
      .prepare('SELECT fingerprint, draft FROM session_shrinks WHERE session_id = ? ORDER BY id')
      .all(sessionId) as { fingerprint: string; draft: string }[];
    return rows.map(({ fingerprint, draft }) => ({
      fingerprint,
      draft: parseJson<unknown>(draft, null),
    }));
  }

  setMeta(key: string, value: string): void {
    this.db
      .prepare(
        `INSERT INTO app_meta (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value;`,
      )
      .run(key, value);
  }

  clearPresenceRecords(): void {
    this.db.prepare("DELETE FROM app_meta WHERE key GLOB 'presence:*'").run();
  }

  getMeta(key: string): string | null {
    const row = this.db.prepare('SELECT value FROM app_meta WHERE key = ?;').get(key) as
      { value: string } | undefined;
    return row?.value ?? null;
  }

  /** Runs `fn` inside a single SQLite transaction. */
  transaction<T>(fn: () => T): () => T {
    return this.db.transaction(fn);
  }

  close(): void {
    /*
     * Idempotent, so "the store has no live connection" is a state this object can be in and stay in. The caller
     * that needs it most is the delete-everything path (#10): it closes the connection to unlink the file, and a
     * reopen can fail — after which the store must still survive its own shutdown (`dispose`) and a second
     * deletion attempt without throwing from the teardown.
     */
    if (!this.connected) return;
    this.connected = false;
    this.db.close();
  }
}

/*
 * A `learning_events` row as a `LearningEvent`.
 *
 * Every column is read by name and type. The one thing TypeScript cannot check is that `payload`
 * matches the member `type` selects, so the union is named here once — with the reason — rather than
 * asserted at the call site.
 */
function mapEvent(row: SqlRow): LearningEvent {
  return {
    id: readText(row, 'learning_events', 'id'),
    sessionId: readText(row, 'learning_events', 'session_id'),
    type: readText(row, 'learning_events', 'type') as LearningEventType,
    source: readText(row, 'learning_events', 'source') as LearningEventSource,
    at: readText(row, 'learning_events', 'at'),
    payload: parseJson<Record<string, unknown>>(readText(row, 'learning_events', 'payload'), {}),
  } as LearningEvent;
}

function mapMoodEntry(row: SqlRow): MoodEntry {
  return {
    date: readText(row, 'mood_entries', 'date'),
    mood: readInt(row, 'mood_entries', 'mood'),
    note: readText(row, 'mood_entries', 'note'),
    updatedAt: readText(row, 'mood_entries', 'updated_at'),
  };
}

function mapLearnerPreference(row: SqlRow): LearnerPreference {
  const scope = readText(row, 'learner_preferences', 'scope') as LearnerPreferenceScope;
  const value = parseJson<unknown>(readText(row, 'learner_preferences', 'value'), null);
  const problems = preferenceValueProblems(scope, value);
  if (problems.length > 0) {
    // A stored value that no longer fits its scope is corruption, not something to render: reading
    // it loudly beats casting it and letting a trait-shaped value reach the panel (AG6.1).
    throw new RangeError(
      `learner_preferences value is outside its scope vocabulary: ${problems.join('; ')}`,
    );
  }
  const common = {
    id: readText(row, 'learner_preferences', 'id'),
    sessionId: readText(row, 'learner_preferences', 'session_id'),
    evidence: {
      windowStart: readText(row, 'learner_preferences', 'evidence_window_start'),
      windowEnd: readText(row, 'learner_preferences', 'evidence_window_end'),
      sampleSize: readInt(row, 'learner_preferences', 'evidence_sample_size'),
    },
    source: readText(row, 'learner_preferences', 'source'),
    confirmedAt: readNullableText(row, 'learner_preferences', 'confirmed_at'),
    expiresAt: readNullableText(row, 'learner_preferences', 'expires_at'),
    createdAt: readText(row, 'learner_preferences', 'created_at'),
  };
  // Narrowed per scope now that the value is typed: the cast cannot be reached without the
  // problems check above having passed, which is exactly the type's own rule.
  switch (scope) {
    case 'task-size':
      return { ...common, scope, value: value as TaskSizePreferenceValue };
    case 'intervention':
      return { ...common, scope, value: value as InterventionPreferenceValue };
    case 'explanation':
      return { ...common, scope, value: value as ExplanationPreferenceValue };
    case 'resume':
      return { ...common, scope, value: value as ResumePreferenceValue };
  }
}

function mapResumeTiming(row: SqlRow): ResumeCardTiming {
  return {
    checkpointId: readText(row, 'resume_cards', 'checkpoint_id'),
    shownAt: readText(row, 'resume_cards', 'shown_at'),
    acceptedAt: readNullableText(row, 'resume_cards', 'accepted_at') ?? undefined,
    dismissedAt: readNullableText(row, 'resume_cards', 'dismissed_at') ?? undefined,
    resumeLatencyMs: readNullableInt(row, 'resume_cards', 'resume_latency_ms') ?? undefined,
  };
}

function mapOutcome(row: SqlRow): InterventionOutcome {
  const acceptedAt = readNullableText(row, 'outcomes', 'accepted_at');
  const dismissedAt = readNullableText(row, 'outcomes', 'dismissed_at');
  const continuedAt = readNullableText(row, 'outcomes', 'continued_at');
  const quizOutcome = readNullableText(row, 'outcomes', 'quiz_outcome');
  return {
    id: readText(row, 'outcomes', 'id'),
    interventionId: readText(row, 'outcomes', 'intervention_id'),
    sessionId: readText(row, 'outcomes', 'session_id'),
    at: readText(row, 'outcomes', 'at'),
    state: readText(row, 'outcomes', 'state') as LearningState,
    action: readText(row, 'outcomes', 'action') as InterventionOutcome['action'],
    accepted: readFlag(row, 'outcomes', 'accepted'),
    dismissed: readFlag(row, 'outcomes', 'dismissed'),
    taskCompleted: readFlag(row, 'outcomes', 'task_completed'),
    resumeLatencyMs: readNullableInt(row, 'outcomes', 'resume_latency_ms'),
    quizOutcome: quizOutcome === 'correct' || quizOutcome === 'incorrect' ? quizOutcome : null,
    ...(acceptedAt === null ? {} : { acceptedAt }),
    ...(dismissedAt === null ? {} : { dismissedAt }),
    ...(continuedAt === null ? {} : { continuedAt }),
  };
}

function mapMaterial(row: SqlRow): MaterialDocument {
  return {
    id: readText(row, 'materials', 'id'),
    title: readText(row, 'materials', 'title'),
    format: readText(row, 'materials', 'format') as MaterialFormat,
    source: readText(row, 'materials', 'source') as MaterialSource,
    contentHash: readText(row, 'materials', 'content_hash'),
    sections: parseJson<MaterialSection[]>(readText(row, 'materials', 'sections'), []),
    warnings: parseJson<string[]>(readText(row, 'materials', 'warnings'), []),
    importedAt: readText(row, 'materials', 'imported_at'),
  };
}

function mapSession(row: SqlRow): SessionRecord {
  const engineState = parseJson<StateEngineState | null>(
    readText(row, 'learning_sessions', 'engine_state'),
    null,
  );
  return {
    session: {
      id: readText(row, 'learning_sessions', 'id'),
      courseId: readText(row, 'learning_sessions', 'course_id'),
      startedAt: readText(row, 'learning_sessions', 'started_at'),
      endedAt: readNullableText(row, 'learning_sessions', 'ended_at') ?? undefined,
      state: (engineState?.state ?? 'READY') as LearningState,
      currentTaskId: readNullableText(row, 'learning_sessions', 'current_task_id') ?? undefined,
      lastActiveTaskId:
        readNullableText(row, 'learning_sessions', 'last_active_task_id') ?? undefined,
      completedTaskIds: engineState?.completedTaskIds ?? [],
      /*
       * Read out of the blob, like `completedTaskIds` above, and defaulted the same way. A session
       * written before the learner could reorder anything has no `taskOrder` in its JSON, and
       * `undefined` would travel as far as the renderer, which would then have to know that "no order"
       * and "an empty order" are the same thing. They are, and saying so once here is cheaper than
       * every reader having to work it out.
       */
      taskOrder: engineState?.taskOrder ?? [],
      updatedAt: readText(row, 'learning_sessions', 'started_at'),
    },
    engineState: engineState as StateEngineState,
  };
}

function mapCheckpoint(row: SqlRow): LearningCheckpoint {
  return {
    id: readText(row, 'checkpoints', 'id'),
    sessionId: readText(row, 'checkpoints', 'session_id'),
    conceptId: readText(row, 'checkpoints', 'concept_id'),
    conceptTitle: readText(row, 'checkpoints', 'concept_title'),
    goal: readText(row, 'checkpoints', 'goal'),
    mastered: parseJsonArray(readText(row, 'checkpoints', 'mastered')),
    unresolved: parseJsonArray(readText(row, 'checkpoints', 'unresolved')),
    currentTaskId: readText(row, 'checkpoints', 'current_task_id'),
    currentTaskTitle: readText(row, 'checkpoints', 'current_task_title'),
    // The column keeps the name it was given (#194): renaming it would be a migration for a word, and
    // the SQL is not the contract the agent and the renderer read. It holds the course's position.
    courseStep: readInt(row, 'checkpoints', 'current_step'),
    frictionState: readText(row, 'checkpoints', 'friction_state') as LearningState,
    nextBestAction: {
      key: readText(row, 'checkpoints', 'next_action_key') as DomainMessageKey,
      params: parseJson<Record<string, string>>(
        readText(row, 'checkpoints', 'next_action_params'),
        {},
      ),
    },
    createdAt: readText(row, 'checkpoints', 'created_at'),
  };
}

function mapAgentProposal(row: SqlRow): StoredAgentProposal {
  return {
    proposal: {
      id: readText(row, 'agent_proposals', 'id'),
      sessionId: readText(row, 'agent_proposals', 'session_id'),
      kind: readText(row, 'agent_proposals', 'kind') as AgentProposal['kind'],
      payload: parseJson<Record<string, unknown>>(readText(row, 'agent_proposals', 'payload'), {}),
      proposedAt: readText(row, 'agent_proposals', 'proposed_at'),
      expiresAt: readText(row, 'agent_proposals', 'expires_at'),
      proposalHash: readText(row, 'agent_proposals', 'proposal_hash'),
      stateFingerprint: readText(row, 'agent_proposals', 'state_fingerprint'),
      idempotencyKey: readText(row, 'agent_proposals', 'idempotency_key'),
      createdBy: readText(row, 'agent_proposals', 'created_by'),
    },
    status: readText(row, 'agent_proposals', 'status'),
    confirmedAt: readNullableText(row, 'agent_proposals', 'confirmed_at'),
    executedAt: readNullableText(row, 'agent_proposals', 'executed_at'),
    eventId: readNullableText(row, 'agent_proposals', 'event_id'),
    refusalReason: readNullableText(row, 'agent_proposals', 'refusal_reason'),
  };
}

/**
 * Stored args were validated on the way in, but a corrupted row must degrade to "no args
 * recorded" rather than throw inside a read: an audit read is never worth a crash.
 */
function parseToolArgs(text: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // fall through to the empty record below
  }
  return {};
}

/**
 * The refusal reason a row carries, checked against the closed list rather than cast.
 *
 * `status` is narrowed the same way beside it: a corrupted row should read as "no reason recorded"
 * rather than hand the renderer a reason no message key maps to — which is the one way this column
 * could show a learner an untranslatable string.
 */
function readRefusalReason(row: SqlRow): ToolCall['error'] {
  const raw = readNullableText(row, 'tool_calls', 'error');
  return raw !== null && (TOOL_REFUSAL_REASONS as readonly string[]).includes(raw)
    ? (raw as ToolCall['error'])
    : null;
}
