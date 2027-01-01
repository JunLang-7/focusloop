import { beforeEach, expect, it, vi } from 'vitest';
import * as notifications from 'expo-notifications';
import { remind } from './notifications';

const platform = vi.hoisted(() => ({ OS: 'android' }));
vi.mock('react-native', () => ({ Platform: platform }));
vi.mock('expo-notifications', () => ({
  AndroidImportance: { HIGH: 4 },
  IosAuthorizationStatus: { PROVISIONAL: 3 },
  SchedulableTriggerInputTypes: { DATE: 'date' },
  setNotificationHandler: vi.fn(),
  setNotificationChannelAsync: vi.fn(),
  getPermissionsAsync: vi.fn(),
  requestPermissionsAsync: vi.fn(),
  scheduleNotificationAsync: vi.fn(),
  cancelScheduledNotificationAsync: vi.fn(),
  dismissNotificationAsync: vi.fn(),
}));
beforeEach(() => {
  platform.OS = 'android';
  vi.clearAllMocks();
  vi.mocked(notifications.getPermissionsAsync).mockResolvedValue({
    status: 'undetermined',
    granted: false,
  } as notifications.NotificationPermissionsStatus);
});

it('creates a channel before permission and replaces the same one-shot OS reminder', async () => {
  vi.mocked(notifications.requestPermissionsAsync).mockResolvedValue({
    granted: true,
  } as notifications.NotificationPermissionsStatus);
  const due = Date.now() + 60000;
  expect(await remind(due)).toBe(true);
  expect(notifications.setNotificationChannelAsync).toHaveBeenCalledBefore(
    vi.mocked(notifications.requestPermissionsAsync),
  );
  expect(notifications.scheduleNotificationAsync).toHaveBeenCalledWith(
    expect.objectContaining({
      identifier: 'focusloop-prepare',
      trigger: { type: 'date', channelId: 'focusloop-prepare', date: new Date(due) },
    }),
  );
  await remind(null);
  expect(notifications.cancelScheduledNotificationAsync).toHaveBeenCalledWith('focusloop-prepare');
  expect(notifications.dismissNotificationAsync).toHaveBeenCalledWith('focusloop-prepare');
});
it('reports refused permission and keeps the in-app countdown', async () => {
  vi.mocked(notifications.requestPermissionsAsync).mockResolvedValue({
    granted: false,
  } as notifications.NotificationPermissionsStatus);
  expect(await remind(Date.now() + 60000)).toBe(false);
  expect(notifications.scheduleNotificationAsync).not.toHaveBeenCalled();
});
it('cancels a later pending notification when joining an already overdue round', async () => {
  vi.mocked(notifications.getPermissionsAsync).mockResolvedValue({
    granted: true,
  } as notifications.NotificationPermissionsStatus);
  await remind(Date.now() - 10000);
  expect(notifications.cancelScheduledNotificationAsync).toHaveBeenCalledOnce();
  expect(notifications.scheduleNotificationAsync).not.toHaveBeenCalled();
});

it('uses one Android notification identifier when a deadline changes', async () => {
  vi.mocked(notifications.getPermissionsAsync).mockResolvedValue({
    granted: true,
  } as notifications.NotificationPermissionsStatus);
  const start = Date.now();
  await remind(start + 60_000);
  await remind(start + 180_000);
  const calls = vi.mocked(notifications.scheduleNotificationAsync).mock.calls;
  expect(calls).toHaveLength(2);
  expect(calls[1]?.[0].identifier).toBe(calls[0]?.[0].identifier);
  expect(calls[1]?.[0].trigger).toMatchObject({ date: new Date(start + 180_000) });
});

it('accepts provisional iOS authorization and clears the reminder on start', async () => {
  platform.OS = 'ios';
  vi.mocked(notifications.getPermissionsAsync).mockResolvedValue({
    granted: false,
    status: 'granted',
    ios: { status: notifications.IosAuthorizationStatus.PROVISIONAL },
  } as notifications.NotificationPermissionsStatus);
  const due = Date.now() + 60000;
  expect(await remind(due)).toBe(true);
  expect(notifications.setNotificationChannelAsync).not.toHaveBeenCalled();
  expect(notifications.requestPermissionsAsync).not.toHaveBeenCalled();
  expect(notifications.scheduleNotificationAsync).toHaveBeenCalledWith(
    expect.objectContaining({ trigger: expect.objectContaining({ date: new Date(due) }) }),
  );
  await remind(null);
  expect(notifications.cancelScheduledNotificationAsync).toHaveBeenCalledWith('focusloop-prepare');
  expect(notifications.dismissNotificationAsync).toHaveBeenCalledWith('focusloop-prepare');
});
