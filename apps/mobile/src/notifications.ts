import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';
import { PREPARATION_NOTICE } from '@focusloop/shared-types';

const id = 'focusloop-prepare';
Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: true,
    shouldSetBadge: false,
  }),
});

/** One OS-owned deadline keeps working when the phone suspends JavaScript. */
export async function remind(due: number | null) {
  if (due === null) {
    await Notifications.cancelScheduledNotificationAsync(id);
    await Notifications.dismissNotificationAsync(id);
    return true;
  }
  if (Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync(id, {
      name: '专注前提醒',
      importance: Notifications.AndroidImportance.HIGH,
      sound: 'default',
    });
  }
  let permission = await Notifications.getPermissionsAsync();
  if (permission.status === 'undetermined')
    permission = await Notifications.requestPermissionsAsync();
  if (
    !permission.granted &&
    permission.ios?.status !== Notifications.IosAuthorizationStatus.PROVISIONAL
  )
    return false;
  if (due <= Date.now()) {
    // A late join can move the deadline into the past. Do not leave a later local alarm pending.
    await Notifications.cancelScheduledNotificationAsync(id);
    return true;
  }
  await Notifications.scheduleNotificationAsync({
    identifier: id,
    content: { ...PREPARATION_NOTICE.zh, sound: 'default' },
    trigger: {
      type: Notifications.SchedulableTriggerInputTypes.DATE,
      date: new Date(due),
      channelId: id,
    },
  });
  return true;
}
