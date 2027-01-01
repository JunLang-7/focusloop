/** A single idea the learner is meant to acquire. */
export interface Concept {
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  readonly order: number;
  readonly keyPoints: readonly string[];
}

export type MicroTaskKind = 'read' | 'practice' | 'quiz';

export interface MicroTask {
  readonly id: string;
  readonly courseId: string;
  readonly conceptId: string;
  readonly title: string;
  readonly instructions: string;
  readonly kind: MicroTaskKind;
  /** Deliberately small: 2–8 minutes keeps initiation friction low. */
  readonly estimatedMinutes: number;
  readonly order: number;
}

export interface Quiz {
  readonly id: string;
  readonly taskId: string;
  readonly conceptId: string;
  readonly question: string;
  readonly options: readonly string[];
  readonly answerIndex: number;
  readonly explanation: string;
}

export interface Course {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly concepts: readonly Concept[];
  readonly microTasks: readonly MicroTask[];
  readonly quizzes: readonly Quiz[];
}

/**
 * A scripted interruption used by the demo fixtures and the event simulator.
 * `afterTaskId` makes the fixture deterministic.
 */
export interface InterruptionFixture {
  readonly id: string;
  readonly courseId: string;
  readonly afterTaskId: string;
  readonly kind: 'distraction' | 'idle' | 'confusion' | 'overload';
  readonly durationMs: number;
  readonly description: string;
}

export interface StudyChoice {
  readonly id: string;
  readonly included: boolean;
  readonly read: number;
  readonly quiz: number;
}

export function studyChoices(course: Course): StudyChoice[] {
  return course.concepts.map(({ id }) => ({
    id,
    included: true,
    read:
      course.microTasks.find((t) => t.conceptId === id && t.kind === 'read')?.estimatedMinutes ?? 3,
    quiz:
      course.microTasks.find((t) => t.conceptId === id && t.kind === 'quiz')?.estimatedMinutes ?? 2,
  }));
}

export function arrangeStudy(course: Course, choices: readonly StudyChoice[]): Course {
  const valid = (v: number) => Number.isInteger(v) && v >= 1 && v <= 30;
  if (
    !Array.isArray(choices) ||
    choices.length !== course.concepts.length ||
    !choices.some((c) => c.included) ||
    new Set(choices.map((c) => c.id)).size !== choices.length ||
    choices.some(
      (c) =>
        !course.concepts.some((p) => p.id === c.id) ||
        typeof c.included !== 'boolean' ||
        !valid(c.read) ||
        !valid(c.quiz),
    )
  )
    throw Error('Invalid study choices');
  const selected = choices.filter((c) => c.included);
  const concepts = selected.map((c, order) => ({
    ...course.concepts.find((p) => p.id === c.id)!,
    order,
  }));
  const microTasks = selected
    .flatMap((c) =>
      course.microTasks
        .filter((t) => t.conceptId === c.id)
        .map((t) => ({ ...t, estimatedMinutes: t.kind === 'quiz' ? c.quiz : c.read })),
    )
    .map((t, order) => ({ ...t, order }));
  const quizzes = selected.flatMap((c) => course.quizzes.filter((q) => q.conceptId === c.id));
  return { ...course, concepts, microTasks, quizzes };
}
