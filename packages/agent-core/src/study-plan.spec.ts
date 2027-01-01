import { studyChoices } from '@focusloop/shared-types';
import { expect, it, vi } from 'vitest';
import { OpenAICompatibleProvider, createProviderSelection } from '@focusloop/llm-provider';
import { createTestEngine } from './test-helpers';

const body = 'Trees contain nodes. Binary trees have up to two children.';
const lesson = {
  section: 0,
  quote: 'Trees contain nodes.',
  point: 'A tree contains nodes.',
  action: 'Draw a small tree.',
  question: 'What does a tree contain?',
  options: ['Nodes', 'Nothing', 'Only edges'],
  answer: 0,
  explanation: 'Trees contain nodes.',
};
it('requires opt-in, binds a preview to the source, then saves the actual AI quiz', async () => {
  const complete = vi.fn(async () => ({
    providerId: 'fixture',
    model: 'fixture',
    latencyMs: 1,
    text: JSON.stringify([lesson]),
  }));
  const ctx = createTestEngine({
    providers: createProviderSelection({
      id: 'fixture',
      model: 'fixture',
      offline: false,
      complete,
    }),
  });
  const e = ctx.engine;
  try {
    const local = await e.planMaterial('tree.txt', body, false);
    expect(local.mode).toBe('local');
    expect(complete).not.toHaveBeenCalled();
    const plan = await e.planMaterial('tree.txt', body, true);
    expect(plan.mode).toBe('ai');
    expect(e.listMaterials()).toHaveLength(0);
    expect(() => e.importMaterial('tree.txt', body + ' changed', plan.token)).toThrow();
    expect(() => e.importMaterial('tree.txt', body, local.token)).toThrow();
    e.importMaterial('tree.txt', body, plan.token);
    e.refreshAuthoredCourses();
    expect(e.getCourse(plan.course.id)?.quizzes[0]?.question).toBe(lesson.question);
    expect((await e.planMaterial('tree.txt', body, true)).mode).toBe('existing');
    expect(complete).toHaveBeenCalledTimes(1);
  } finally {
    ctx.close();
  }
});
it.each([
  'invalid',
  JSON.stringify([{ ...lesson, quote: 'made up' }]),
  JSON.stringify([{ ...lesson, answer: 4 }]),
])('rejects ungrounded or malformed output %s', async (text) => {
  const ctx = createTestEngine({
    providers: createProviderSelection({
      id: 'fixture',
      model: 'fixture',
      offline: false,
      complete: async () => ({ text, providerId: 'fixture', model: 'fixture', latencyMs: 1 }),
    }),
  });
  try {
    const p = await ctx.engine.planMaterial('a.txt', body, true);
    expect(p.mode).toBe('fallback');
    expect(p.course.quizzes).toHaveLength(1);
  } finally {
    ctx.close();
  }
});

it('uses the compatible chat endpoint without exposing a file path, and falls back when offline', async () => {
  const send = vi.fn<typeof fetch>(
    async () =>
      new Response(
        JSON.stringify({
          choices: [{ message: { role: 'assistant', content: JSON.stringify([lesson]) } }],
        }),
        { status: 200 },
      ),
  );
  const provider = new OpenAICompatibleProvider({
    providerId: 'fixture',
    model: 'study',
    apiKey: 'local-test',
    baseUrl: 'https://provider.invalid/v1',
    fetchImpl: send,
  });
  const ctx = createTestEngine({ providers: createProviderSelection(provider) });
  try {
    const answer = await ctx.engine.planMaterial('private-name.txt', body, true);
    expect(answer.mode).toBe('ai');
    expect(send.mock.calls[0]?.[0]).toBe('https://provider.invalid/v1/chat/completions');
    expect(send.mock.calls[0]?.[1]?.body).not.toContain('private-name.txt');
    send.mockRejectedValueOnce(new Error('offline'));
    const backup = await ctx.engine.planMaterial('private-name.txt', body, true);
    expect(backup.mode).toBe('fallback');
    expect(backup.course.quizzes[0]?.options).toHaveLength(3);
  } finally {
    ctx.close();
  }
});

it('rejects empty, duplicate and invalid choices before saving, then persists the selected order', async () => {
  const ctx = createTestEngine();
  try {
    const content = 'Alpha lesson text.\n\nBeta lesson text.\n\nGamma lesson text.';
    const e = ctx.engine;
    const p = await e.planMaterial('study.txt', content, false);
    const list = studyChoices(p.course);
    const save = (choices: typeof list) => e.importMaterial('study.txt', content, p.token, choices);
    expect(() => save(list.map((c) => ({ ...c, included: false })))).toThrow();
    expect(() => save(list.map(() => list[0]!))).toThrow();
    expect(() => save(list.map((c) => ({ ...c, read: 0 })))).toThrow();
    expect(e.listMaterials()).toHaveLength(0);
    save([{ ...list[1]!, read: 7, quiz: 4 }, list[0]!, { ...list[2]!, included: false }]);
    e.refreshAuthoredCourses();
    const saved = e.getCourse(p.course.id)!;
    expect(saved.microTasks.map((t) => t.estimatedMinutes)).toEqual([7, 4, 3, 2]);
    expect(saved.concepts[0]?.id).toBe(list[1]?.id);
    expect(saved.quizzes.map((q) => q.taskId).sort()).toEqual(
      saved.microTasks
        .filter((t) => t.kind === 'quiz')
        .map((t) => t.id)
        .sort(),
    );
  } finally {
    ctx.close();
  }
});
