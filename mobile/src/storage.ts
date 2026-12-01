import AsyncStorage from '@react-native-async-storage/async-storage';

/**
 * Small, non-secret settings kept on the phone: signed in or not, the face,
 * preferences, appearance. Keys and balances never go here.
 */
export async function load<T>(key: string): Promise<T | null> {
  try {
    const raw = await AsyncStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

export function save(key: string, value: unknown) {
  AsyncStorage.setItem(key, JSON.stringify(value)).catch(() => {});
}
