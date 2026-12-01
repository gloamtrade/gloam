import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';

import { whilePrompting } from '@/security/prompting';

// While the app is open, an arrival still shows as a banner, quietly.
if (Platform.OS !== 'web') {
  Notifications.setNotificationHandler({
    handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: false, shouldSetBadge: false }),
  });
}

/** Whether the phone lets Gloam notify, without asking. */
export async function notificationsAllowed(): Promise<boolean> {
  if (Platform.OS === 'web') return false;
  try {
    return (await Notifications.getPermissionsAsync()).granted;
  } catch {
    return false;
  }
}

/** Asks once; true when the phone lets Gloam notify. The web preview never notifies. */
export async function allowNotifications(): Promise<boolean> {
  if (Platform.OS === 'web') return false;
  try {
    const now = await Notifications.getPermissionsAsync();
    if (now.granted) return true;
    if (!now.canAskAgain) return false;
    const asked = await whilePrompting(() => Notifications.requestPermissionsAsync());
    return asked.granted;
  } catch {
    return false;
  }
}

/**
 * Money arrived. Never says how much, and never who sent it by name: a lock
 * screen is seen by whoever holds the phone.
 */
export async function notifyArrived() {
  if (!(await notificationsAllowed())) return;
  await Notifications.scheduleNotificationAsync({
    content: { title: 'Money arrived', body: "It's in your private balance." },
    trigger: null,
  }).catch(() => {});
}
