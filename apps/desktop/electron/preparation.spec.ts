import { expect, it, vi } from 'vitest';
import { createPreparation } from './preparation';
import { parsePreparation } from './ipc/validate';
import { payload } from './ipc/payloads';

function setup() {
  const data = new Map<string, string>();
  const options = {
    store: {
      getMeta: (key: string) => data.get(key) ?? null,
      setMeta: (key: string, value: string) => {
        data.set(key, value);
      },
    },
    now: () => 10_000,
    studying: () => false,
    notify: vi.fn(),
    dismiss: vi.fn(),
    publish: vi.fn(),
    address: () => undefined,
  };
  return { options, timer: createPreparation(options), data };
}
it('reminds once on a late tick, even when restarted, and stops immediately at focus', async () => {
  const { timer, options } = setup();
  await timer.command(1);
  options.now = () => 69_999;
  timer.tick();
  expect(options.notify).not.toHaveBeenCalled();
  options.now = () => 81_000;
  timer.open();
  timer.tick();
  timer.tick();
  timer.dispose();
  const next = createPreparation(options);
  next.tick();
  expect(options.notify).toHaveBeenCalledTimes(1);
  await next.command('focus');
  expect(options.dismiss).toHaveBeenCalled();
  options.now = () => 610_000;
  next.tick();
  expect(options.notify).toHaveBeenCalledTimes(1);
  expect(next.view().history).toEqual([{ openedAt: 10_000, focusedAt: 81_000 }]);
});
it('does not prompt during an existing task and handles a missing network locally', async () => {
  const { timer, options, data } = setup();
  options.studying = () => true;
  options.now = () => 900_000;
  timer.tick();
  expect(options.notify).not.toHaveBeenCalled();
  await timer.command('pair');
  expect(timer.view().link).toBe('unavailable');
  await timer.command('unpair');
  expect(timer.view().link).toBe('off');
  await timer.command('focus');
  data.clear();
  timer.reset();
  expect(timer.view().history).toEqual([]);
  expect(timer.view().qr).toBeNull();
});
it('validates IPC controls and exposes no arbitrary host or duration', () => {
  for (const action of [
    'pair',
    'pair-relay',
    'open',
    'focus',
    'close',
    'unpair',
    1,
    3,
    5,
    10,
    15,
  ] as const) {
    expect(parsePreparation('change', payload.preparation(action))).toBe(action);
  }
  for (const command of ['listen', '0.0.0.0', null, 0, 99, true, {}, '5']) {
    expect(() => parsePreparation('change', { command })).toThrow();
  }
});

it('requires desktop configuration before enabling relay pairing', async () => {
  const { timer, data } = setup();
  await expect(timer.command('pair-relay')).rejects.toThrow('Relay unavailable');
  expect(timer.view().link).toBe('off');
  expect(data.has('preparation:phone')).toBe(false);
  timer.dispose();
});
