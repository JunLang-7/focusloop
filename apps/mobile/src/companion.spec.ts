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

it('starts idle and adopts an active peer round while keeping closed or active restores intact', async () => {
  const { app, options } = setup();
  await app.settled();
  expect(options.remind).toHaveBeenCalledWith(null);
  app.receive(startPreparation(80_000));
  await app.settled();
  expect(options.remind).toHaveBeenLastCalledWith(380_000);
  const activeRestored = setup(options.save.mock.calls.at(-1)![0]);
  await activeRestored.app.settled();
  expect(activeRestored.options.remind).toHaveBeenCalledWith(380_000);
  app.act('close');
  await app.settled();
  const closedRestored = setup(options.save.mock.calls.at(-1)![0]);
  await closedRestored.app.settled();
  expect(closedRestored.options.remind).toHaveBeenCalledWith(null);
});

it('keeps a deadline across app switches and a cold restart, then cancels when the desktop starts', async () => {
  const { app, options } = setup();
  app.act('open');
  await app.settled();
  expect(options.remind).toHaveBeenLastCalledWith(400_000);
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
  expect(options.send).toHaveBeenCalledTimes(2);
});

it('restarts an active round from now without adding history', async () => {
  const { app, options } = setup();
  app.act('open');
  await app.settled();
  options.now.mockReturnValue(150_000);
  app.act('restart');
  await app.settled();
  expect(app.view().round.openedAt).toBe(150_001);
  expect(app.view().history).toEqual([]);
  expect(options.remind).toHaveBeenLastCalledWith(450_001);
});

it('publishes an offline start and drains a pending permission request before cancellation', async () => {
  const { options, app } = setup();
  await app.settled();
  let resolve!: () => void;
  options.remind.mockImplementationOnce(
    () =>
      new Promise<boolean>((r) => {
        resolve = () => r(true);
      }),
  );
  app.act('open');
  await Promise.resolve();
  options.now.mockReturnValue(144_000);
  app.act('focus');
  expect(options.send.mock.calls[1]?.[0]).toMatchObject({ focusedAt: 144_000 });
  resolve();
  await app.settled();
  expect(options.remind.mock.calls).toEqual([[null], [400_000], [null]]);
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
  app.act('open');
  await app.settled();
  expect(app.view()).toMatchObject({ saved: false, notifications: false });
  app.act('focus');
  expect(app.view().round.focusedAt).toBe(100_000);
});

it('moves 1 minute to 3 from the original start, then cancels without adding history', async () => {
  const { app, options } = setup();
  app.act(1);
  await app.settled();
  expect(options.remind.mock.calls).toEqual([[null]]);
  app.act('open');
  await app.settled();
  expect(options.remind.mock.calls).toEqual([[null], [160_000]]);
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
  app.act('open');
  options.now.mockReturnValue(112_000);
  app.act('focus');
  const focused = app.view().round;
  expect(app.view().history).toHaveLength(1);
  app.clearHistory();
  app.receive(changePreparation(focused, 'close', 119_000));
  await app.settled();
  expect(app.view().history).toHaveLength(0);
  const { app: restarted } = setup(options.save.mock.calls.at(-1)![0]);
  restarted.receive(focused);
  await restarted.settled();
  expect(restarted.view().history).toHaveLength(0);
});

it('keeps a restart and cancellation when the other device reconnects with stale data', async () => {
  const phone = setup();
  const desktop = setup();
  desktop.app.act('open');
  const stale = desktop.app.view().round;
  phone.app.receive(stale);
  phone.options.now.mockReturnValue(120_000);
  phone.app.act('restart');
  const restarted = phone.app.view().round;
  desktop.app.receive(restarted);
  expect(desktop.app.view().round).toEqual(restarted);
  desktop.options.now.mockReturnValue(150_000);
  desktop.app.act('close');
  phone.app.receive(desktop.app.view().round);
  phone.app.receive(stale);
  phone.app.receive(restarted);
  await phone.app.settled();
  expect(phone.app.view().round.closedAt).toBe(150_000);
  expect(phone.app.view().history).toEqual([]);
  expect(phone.options.remind).toHaveBeenLastCalledWith(null);
});
