import { describe, expect, it } from 'vitest';
import { pause, resume, start } from './focus-timer';
import { FocusTimerService } from './focus-timer.service';

describe('FocusTimerService', () => {
  it('counts running time across pauses and expires at the shorter limit', () => {
    const service = new FocusTimerService();
    service.sync('s', 't', 0);
    service.set(pause(start(service.state(), 0), 30_000));
    service.shrink('s', 't', 2, 90_000);
    expect(service.state()).toMatchObject({ phase: 'paused', remainingMs: 90_000, progress: 0.25 });
    service.set(resume(service.state(), 100_000));
    service.shrink('s', 't', 1, 110_000);
    expect(service.state()).toMatchObject({
      phase: 'active',
      remainingMs: 20_000,
      endAtMs: 130_000,
      startedAtMs: 0,
    });
    service.shrink('s', 't', 0.5, 115_000);
    expect(service.state()).toMatchObject({ phase: 'expired', remainingMs: 0, progress: 1 });
    expect(service.state().endAtMs).toBeUndefined();
    service.shrink('s', 't', 0.25, 120_000);
    expect(service.state().phase).toBe('expired');
  });

  it('ignores stale owners and longer estimates', () => {
    const service = new FocusTimerService();
    service.sync('s', 't', 0);
    service.set(start(service.state(), 0));
    const original = service.state();
    service.shrink('old', 't', 1, 100);
    service.shrink('s', 'old', 1, 100);
    service.shrink('s', 't', 4, 100);
    expect(service.state()).toBe(original);
  });

  it('keeps an active commitment when the focus page is recreated', () => {
    const service = new FocusTimerService();

    service.sync('session-1', 'task-1', 0);
    service.set(start(service.state(), 0));

    // A route change destroys FocusPage, but the root service is still alive.
    service.sync('session-1', 'task-1', 1_000);

    expect(service.state()).toMatchObject({
      phase: 'active',
      remainingMs: 179_000,
      endAtMs: 180_000,
    });
  });

  it('drops the local commitment when the session or task changes', () => {
    const service = new FocusTimerService();

    service.sync('session-1', 'task-1', 0);
    service.set(start(service.state(), 0));
    service.sync('session-2', 'task-1', 1_000);

    expect(service.state().phase).toBe('ready');
  });
});
