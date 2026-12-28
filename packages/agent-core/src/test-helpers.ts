import { openDatabase, FocusLoopStore } from '@focusloop/persistence';
import { createProviderSelection, type ProviderSelection } from '@focusloop/llm-provider';
import { FocusLoopEngine, type FocusLoopEngineOptions } from './engine';

export interface TestClock {
  now(): string;
  advance(ms: number): string;
  set(iso: string): void;
}

export function createTestClock(startIso = '2026-01-01T00:00:00.000Z'): TestClock {
  let current = Date.parse(startIso);
  return {
    now: () => new Date(current).toISOString(),
    advance: (ms: number) => {
      current += ms;
      return new Date(current).toISOString();
    },
    set: (iso: string) => {
      current = Date.parse(iso);
    },
  };
}

export interface TestEngine {
  readonly engine: FocusLoopEngine;
  readonly store: FocusLoopStore;
  readonly clock: TestClock;
  readonly providers: ProviderSelection;
  close(): void;
}

export function createTestEngine(
  options: {
    databasePath?: string;
    clock?: TestClock;
    providers?: ProviderSelection;
    stateConfig?: FocusLoopEngineOptions['stateConfig'];
    policyConfig?: FocusLoopEngineOptions['policyConfig'];
    simulatorEnabled?: boolean;
    courseCopy?: FocusLoopEngineOptions['courseCopy'];
  } = {},
): TestEngine {
  const db = openDatabase(options.databasePath ?? ':memory:');
  const store = new FocusLoopStore(db);
  const clock = options.clock ?? createTestClock();
  const providers = options.providers ?? createProviderSelection(null);

  let counter = 0;
  const engine = new FocusLoopEngine({
    store,
    providers,
    clock: () => clock.now(),
    idFactory: () => `id-${(counter += 1)}`,
    ...(options.stateConfig === undefined ? {} : { stateConfig: options.stateConfig }),
    ...(options.policyConfig === undefined ? {} : { policyConfig: options.policyConfig }),
    ...(options.simulatorEnabled === undefined
      ? {}
      : { simulatorEnabled: options.simulatorEnabled }),
    ...(options.courseCopy === undefined ? {} : { courseCopy: options.courseCopy }),
  });

  engine.initialize();
  engine.refreshAuthoredCourses();

  return { engine, store, clock, providers, close: () => store.close() };
}
