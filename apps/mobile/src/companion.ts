import {
  changePreparation,
  mergePreparation,
  preparationDue,
  preparationLog,
  restorePreparation,
  type Preparation,
  type PreparationAction,
} from '@focusloop/shared-types';

interface CompanionOptions {
  now(): number;
  save(raw: string): Promise<void>;
  remind(due: number | null): Promise<boolean>;
  send(round: Preparation): void;
  changed(): void;
}

/** Persist and schedule in transition order, including when a peer starts while permission is pending. */
export function createCompanion(raw: string | null, options: CompanionOptions) {
  const { now, changed } = options;
  let state = restorePreparation(raw, now());
  let notifications: boolean | null = null;
  let saved = true;
  let writes = Promise.resolve();
  let reminders = Promise.resolve();
  function schedule() {
    const due = preparationDue(state.round);
    reminders = reminders.then(async () => {
      if (due !== preparationDue(state.round)) return;
      try {
        notifications = await options.remind(due);
      } catch {
        notifications = false;
      }
      changed();
    });
  }
  function persist() {
    const data = JSON.stringify(state);
    writes = writes.then(async () => {
      try {
        await options.save(data);
        saved = true;
      } catch {
        saved = false;
      }
      changed();
    });
  }
  function apply(round: Preparation, local: boolean) {
    if (JSON.stringify(round) === JSON.stringify(state.round)) return;
    const previous = preparationDue(state.round);
    const sameRecord =
      state.round.openedAt === round.openedAt && state.round.focusedAt === round.focusedAt;
    state = { round, history: sameRecord ? state.history : preparationLog(state.history, round) };
    persist();
    if (previous !== preparationDue(round)) schedule();
    if (local) options.send(round);
    changed();
  }
  persist();
  schedule();
  return {
    view: () => ({ ...state, notifications, saved }),
    act: (action: PreparationAction) => apply(changePreparation(state.round, action, now()), true),
    receive: (peer: Preparation) => apply(mergePreparation(state.round, peer), false),
    schedule,
    clearHistory() {
      state = { ...state, history: [] };
      persist();
      changed();
    },
    async settled() {
      await Promise.all([writes, reminders]);
    },
  };
}
