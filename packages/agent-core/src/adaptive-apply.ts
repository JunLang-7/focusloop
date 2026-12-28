import { isAdaptiveTaskDraft } from '@focusloop/shared-types';

/** The session-scoped task shape the apply decision works on. */
export interface SessionTask {
  readonly id: string;
  readonly estimatedMinutes: number;
}

export interface AdaptiveApplyInput {
  readonly draft: unknown;
  readonly sessionTasks: readonly SessionTask[];
  readonly currentTaskId: string;
  readonly currentSessionId: string;
  /** The live fingerprint of the task/state the decision is made against. */
  readonly fingerprint: string;
  /** The fingerprint the learner saw when the draft was proposed. */
  readonly expectedFingerprint: string;
  /** Fingerprints of drafts already applied in this session. */
  readonly appliedFingerprints: readonly string[];
}

export type AdaptiveApplyRefusal =
  | 'invalid-draft'
  | 'session-mismatch'
  | 'task-not-current'
  | 'task-not-found'
  | 'fingerprint-mismatch'
  | 'source-mismatch';

export type AdaptiveApplyResult =
  | {
      readonly status: 'applied';
      readonly tasks: readonly SessionTask[];
      readonly fingerprint: string;
    }
  | {
      readonly status: 'noop';
      readonly tasks: readonly SessionTask[];
      readonly fingerprint: string;
    }
  | { readonly status: 'refused'; readonly reason: AdaptiveApplyRefusal };

/**
 * Apply one confirmed shrink draft to the session's task list.
 *
 * Pure: the caller owns persistence, and the returned `fingerprint` is the live state the decision
 * was made against. A draft is a suggestion until this gate accepts it; shape validation alone never
 * authorizes a write.
 */
export function applyAdaptiveTaskDraft(input: AdaptiveApplyInput): AdaptiveApplyResult {
  const draft = input.draft;
  if (!isAdaptiveTaskDraft(draft)) return refused('invalid-draft');
  if (draft.sessionId !== input.currentSessionId) return refused('session-mismatch');
  if (draft.sourceTaskId !== input.currentTaskId) return refused('task-not-current');

  const index = input.sessionTasks.findIndex((task) => task.id === draft.sourceTaskId);
  const task = index === -1 ? undefined : input.sessionTasks[index];
  if (task === undefined) return refused('task-not-found');

  // A retry is not a second decision: once this confirmed state has been applied, replaying it is
  // a noop even if the live state has moved on since.
  if (input.appliedFingerprints.includes(input.expectedFingerprint)) {
    return { status: 'noop', tasks: input.sessionTasks, fingerprint: input.fingerprint };
  }

  if (input.fingerprint !== input.expectedFingerprint) return refused('fingerprint-mismatch');

  // Shrinking never lengthens. A task already at or below the proposal needs no write; that is also
  // the safe answer when a stale draft's source estimate is larger than the live task.
  if (task.estimatedMinutes <= draft.estimatedMinutes) {
    return { status: 'noop', tasks: input.sessionTasks, fingerprint: input.fingerprint };
  }

  // The draft was built from a different estimate, so applying it would overwrite work that changed
  // since the learner confirmed.
  if (task.estimatedMinutes !== draft.sourceEstimatedMinutes) {
    return refused('source-mismatch');
  }

  return {
    status: 'applied',
    tasks: input.sessionTasks.map((item, at) =>
      at === index ? { ...item, estimatedMinutes: draft.estimatedMinutes } : item,
    ),
    fingerprint: input.fingerprint,
  };
}

function refused(reason: AdaptiveApplyRefusal): AdaptiveApplyResult {
  return { status: 'refused', reason };
}
