import { spawn, spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { afterEach, expect, it, vi } from 'vitest';
import { watchForeground } from './windows-usage';

vi.mock('node:child_process', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  spawn: vi.fn(),
}));

function setup() {
  vi.useFakeTimers();
  vi.spyOn(process, 'platform', 'get').mockReturnValue('win32');
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const kill = vi.fn();
  const child = Object.assign(new EventEmitter(), { stdin, stdout, kill });
  vi.mocked(spawn).mockReturnValue(child as unknown as ReturnType<typeof spawn>);
  const sample = vi.fn();
  const error = vi.fn();
  const stop = watchForeground(sample, error);
  return { stdin, stdout, kill, child, sample, error, stop };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it('issues a single limit for the current sample and invalidates older callbacks', () => {
  const { stdin, stdout, sample, stop, kill, error } = setup();
  stdout.write('ready\r\n1\t1250\tDemo.EXE\r\n');
  expect(sample).toHaveBeenCalledWith('demo.exe', 1.25, expect.any(Function));
  const limit = sample.mock.calls[0]![2];
  limit();
  limit();
  expect(stdin.read().toString()).toBe('1\nlimit 1\n');
  vi.advanceTimersByTime(1000);
  stdout.write('2\t0\tOther.exe\n');
  vi.advanceTimersByTime(1000);
  sample.mock.calls[1]![2]();
  stdout.write('3\n');
  expect(stdin.read().toString()).toBe('2\n3\n');
  expect(sample).toHaveBeenLastCalledWith('', 0, expect.any(Function));
  expect(sample).toHaveBeenCalledTimes(3);
  stop();
  stop();
  expect(kill).toHaveBeenCalledTimes(1);
  expect(error).not.toHaveBeenCalled();
});

it('reports access denial without exposing a process or stopping later samples', () => {
  const { stdout, sample, error, stop } = setup();
  stdout.write('ready\n1\tdenied\n');
  expect(sample).toHaveBeenCalledWith('', 0, expect.any(Function), 'denied');
  vi.advanceTimersByTime(1000);
  stdout.write('2\t0\tDemo.exe\n');
  expect(sample).toHaveBeenLastCalledWith('demo.exe', 0, expect.any(Function));
  expect(error).not.toHaveBeenCalled();
  stop();
});

it('drops a delayed reply across sleep without queuing missed ticks', () => {
  const { stdin, stdout, sample, stop } = setup();
  stdout.write('ready\n');
  vi.advanceTimersByTime(4000);
  stdout.write('1\t0\tDemo.exe\n');
  expect(stdin.read().toString()).toBe('1\n');
  expect(sample).toHaveBeenCalledWith('', 0, expect.any(Function));
  stop();
});

it('rejects paths and reports failure once even if the worker exits', () => {
  const { stdout, child, error, sample, kill } = setup();
  stdout.write('ready\n1\t0\tC:\\Fake\\Demo.exe\n');
  child.emit('exit', 1);
  expect(error).toHaveBeenCalledTimes(1);
  expect(kill).toHaveBeenCalledOnce();
  expect(sample).not.toHaveBeenCalled();
});

it('terminates a stalled worker', () => {
  const { error, kill } = setup();
  vi.advanceTimersByTime(16000);
  expect(error).toHaveBeenCalledOnce();
  expect(kill).toHaveBeenCalledOnce();
});

it.runIf(process.platform === 'win32')(
  'starts hidden and exits on EOF without any sample request',
  () => {
    const { stop } = setup();
    stop();
    const [file, args, options] = vi.mocked(spawn).mock.calls.at(-1)!;
    expect(options).toMatchObject({ windowsHide: true });
    const result = spawnSync(file, args as string[], {
      input: '',
      windowsHide: true,
      encoding: 'utf8',
      timeout: 10000,
    });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout.trim()).toBe('ready');
  },
  15000,
);
