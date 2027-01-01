import { expect, it, vi } from 'vitest';
import { changePreparation, startPreparation } from '@focusloop/shared-types';
import { createCompanion } from './companion';

function setup(raw: string | null = null) {
  const options = {
    now: vi.fn(() => 100_000),
    changed: vi.fn(),
    save: vi.fn(async (_data: string) => {}),
    remind: vi.fn(async (_due: number | null) => true),
    send: vi.fn(),
  };
  const app = createCompanion(raw, options);
  return { options, app };
}

it('keeps a deadline across app switches and a cold restart, then cancels when the desktop starts', async () => {
  const { app, options } = setup();
  await app.settled();
  expect(options.remind).toHaveBeenCalledWith(400_000);
  options.now.mockReturnValue(120_000);
  app.act('open');
  app.act(3);
  await app.settled();
  expect(options.remind).toHaveBeenLastCalledWith(280_000);
  const restored = setup(options.save.mock.calls.at(-1)![0]);
  await restored.app.settled();
  expect(restored.options.remind).toHaveBeenCalledWith(280_000);
  app.receive(changePreparation(startPreparation(80_000), 'focus', 130_000));
  await app.settled();
  expect(options.remind).toHaveBeenLastCalledWith(null);
  expect(app.view().history).toEqual([{ openedAt: 80_000, focusedAt: 130_000 }]);
  expect(options.send).toHaveBeenCalledTimes(1);
});

it('publishes an offline start and drains a pending permission request before cancellation', async () => {
  const { options, app } = setup();
  let resolve!: () => void;
  options.remind.mockImplementationOnce(
    () =>
      new Promise<boolean>((r) => {
        resolve = () => r(true);
      }),
  );
  await Promise.resolve();
  options.now.mockReturnValue(144_000);
  app.act('focus');
  expect(options.send.mock.calls[0]?.[0]).toMatchObject({ focusedAt: 144_000 });
  resolve();
  await app.settled();
  expect(options.remind.mock.calls).toEqual([[400_000], [null]]);
  app.act('open');
  expect(app.view().round.focusedAt).toBe(144_000);
  app.act('close');
  options.now.mockReturnValue(145_000);
  app.act('open');
  await app.settled();
  expect(options.remind).toHaveBeenLastCalledWith(445_000);
});

it('shows failures without losing the ability to start locally', async () => {
  const { options, app } = setup();
  options.save.mockRejectedValue(new Error('storage'));
  options.remind.mockResolvedValue(false);
  await app.settled();
  expect(app.view()).toMatchObject({ saved: false, notifications: false });
  app.act('focus');
  expect(app.view().round.focusedAt).toBe(100_000);
});

it('moves 1 minute to 3 from the original start, then cancels without adding history', async () => {
  const { app, options } = setup();
  app.act(1);
  await app.settled();
  expect(options.remind.mock.calls).toEqual([[160_000]]);
  options.now.mockReturnValue(125_000);
  app.act(3);
  await app.settled();
  expect(app.view().round.openedAt).toBe(100_000);
  expect(options.remind).toHaveBeenLastCalledWith(280_000);
  app.act('close');
  await app.settled();
  expect(options.remind).toHaveBeenLastCalledWith(null);
  expect(app.view().history).toHaveLength(0);
});

it('restores a focused round exactly once after an offline start and repeated desktop sync', async () => {
  const { app, options } = setup();
  const peer = startPreparation(90_000);
  app.receive(peer);
  options.now.mockReturnValue(132_000);
  app.act('focus');
  await app.settled();
  const { app: restarted, options: after } = setup(options.save.mock.calls.at(-1)![0]);
  restarted.receive(peer);
  restarted.receive(app.view().round);
  restarted.receive(peer);
  await restarted.settled();
  expect(restarted.view().history).toEqual([{ openedAt: 90_000, focusedAt: 132_000 }]);
  expect(after.remind.mock.calls).toEqual([[null]]);
  expect(after.send).not.toHaveBeenCalled();
});

it('keeps cleared history empty through a peer close and cold restart', async () => {
  const { app, options } = setup();
  options.now.mockReturnValue(112_000);
  app.act('focus');
  const focused = app.view().round;
  app.clearHistory();
  app.receive(changePreparation(focused, 'close', 119_000));
  await app.settled();
  expect(app.view().history).toHaveLength(0);
  const { app: restarted } = setup(options.save.mock.calls.at(-1)![0]);
  restarted.receive(focused);
  await restarted.settled();
  expect(restarted.view().history).toHaveLength(0);
});
