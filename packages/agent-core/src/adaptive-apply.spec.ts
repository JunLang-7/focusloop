import { describe, expect, it } from 'vitest';
import { applyAdaptiveTaskDraft, type SessionTask } from './adaptive-apply';

const tasks: SessionTask[] = [
  { id: 'task-1', estimatedMinutes: 8 },
  { id: 'task-2', estimatedMinutes: 5 },
];

const draft = {
  operation: 'SHRINK_TASK',
  sessionId: 'session-1',
  sourceTaskId: 'task-1',
  conceptId: 'concept-1',
  sourceEstimatedMinutes: 8,
  estimatedMinutes: 2,
  focus: { source: 'material-sentence', text: 'A grounded sentence.' },
  requiresConfirmation: true,
} as const;

const input = {
  draft,
  sessionTasks: tasks,
  currentTaskId: 'task-1',
  currentSessionId: 'session-1',
  fingerprint: 'fingerprint-1',
  expectedFingerprint: 'fingerprint-1',
  appliedFingerprints: [] as string[],
};

describe('applyAdaptiveTaskDraft', () => {
  it('applies the shrink only to the current task', () => {
    const result = applyAdaptiveTaskDraft(input);

    expect(result).toEqual({
      status: 'applied',
      tasks: [
        { id: 'task-1', estimatedMinutes: 2 },
        { id: 'task-2', estimatedMinutes: 5 },
      ],
      fingerprint: 'fingerprint-1',
    });
  });

  it('does not mutate the input task list', () => {
    const frozen = Object.freeze(tasks.map((task) => Object.freeze({ ...task })));

    applyAdaptiveTaskDraft({ ...input, sessionTasks: frozen });

    expect(frozen[0]?.estimatedMinutes).toBe(8);
  });

  it('refuses a draft that is not confirmed', () => {
    const result = applyAdaptiveTaskDraft({
      ...input,
      draft: { ...draft, requiresConfirmation: false },
    });

    expect(result).toEqual({ status: 'refused', reason: 'invalid-draft' });
  });

  it('refuses a draft from another session', () => {
    const result = applyAdaptiveTaskDraft({ ...input, currentSessionId: 'session-2' });

    expect(result).toEqual({ status: 'refused', reason: 'session-mismatch' });
  });

  it('refuses a draft for a task the learner is not on', () => {
    const result = applyAdaptiveTaskDraft({ ...input, currentTaskId: 'task-2' });

    expect(result).toEqual({ status: 'refused', reason: 'task-not-current' });
  });

  it('refuses when the source task is no longer in the session', () => {
    const result = applyAdaptiveTaskDraft({
      ...input,
      sessionTasks: [{ id: 'task-2', estimatedMinutes: 5 }],
    });

    expect(result).toEqual({ status: 'refused', reason: 'task-not-found' });
  });

  it('refuses when the live fingerprint no longer matches the confirmed one', () => {
    const result = applyAdaptiveTaskDraft({ ...input, fingerprint: 'fingerprint-2' });

    expect(result).toEqual({ status: 'refused', reason: 'fingerprint-mismatch' });
  });

  it('returns noop when the same decision has already been applied', () => {
    const result = applyAdaptiveTaskDraft({
      ...input,
      appliedFingerprints: ['fingerprint-1'],
    });

    expect(result).toEqual({
      status: 'noop',
      tasks,
      fingerprint: 'fingerprint-1',
    });
  });

  it('returns noop when the state moved after the decision was applied', () => {
    const result = applyAdaptiveTaskDraft({
      ...input,
      fingerprint: 'fingerprint-2',
      appliedFingerprints: ['fingerprint-1'],
    });

    expect(result.status).toBe('noop');
  });

  it('refuses when the live task no longer matches the draft source estimate', () => {
    const result = applyAdaptiveTaskDraft({
      ...input,
      sessionTasks: [
        { id: 'task-1', estimatedMinutes: 4 },
        { id: 'task-2', estimatedMinutes: 5 },
      ],
    });

    expect(result).toEqual({ status: 'refused', reason: 'source-mismatch' });
  });

  it('does not lengthen a task that is already at or below the proposed estimate', () => {
    const result = applyAdaptiveTaskDraft({
      ...input,
      sessionTasks: [
        { id: 'task-1', estimatedMinutes: 1 },
        { id: 'task-2', estimatedMinutes: 5 },
      ],
    });

    expect(result.status).toBe('noop');
    if (result.status === 'refused') return;
    expect(result.tasks[0]?.estimatedMinutes).toBe(1);
  });
});
