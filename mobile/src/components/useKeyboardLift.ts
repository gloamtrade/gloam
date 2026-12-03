import { useEffect, useState } from 'react';
import { Keyboard, Platform } from 'react-native';
import { useSafeAreaFrame } from 'react-native-safe-area-context';

/**
 * How far the keyboard covers the app (0 when down), so a bottom tray can sit
 * above it; the tray's own layout transition animates the move. On iOS that is
 * the keyboard's height. Android draws edge to edge, where the window may not
 * shrink for the keyboard, so it is measured against the app's own frame: the
 * part of the keyboard over the frame, which is nothing if Android already made
 * room. The web has none.
 */
export function useKeyboardHeight() {
  const frame = useSafeAreaFrame();
  const [height, setHeight] = useState(0);
  // Android: where the keyboard's top edge is on screen (null when down).
  const [top, setTop] = useState<number | null>(null);
  useEffect(() => {
    if (Platform.OS === 'ios') {
      const show = Keyboard.addListener('keyboardWillShow', (e) => setHeight(e.endCoordinates.height));
      const hide = Keyboard.addListener('keyboardWillHide', () => setHeight(0));
      return () => {
        show.remove();
        hide.remove();
      };
    }
    if (Platform.OS !== 'android') return;
    const show = Keyboard.addListener('keyboardDidShow', (e) => setTop(e.endCoordinates.screenY));
    const hide = Keyboard.addListener('keyboardDidHide', () => setTop(null));
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);
  if (Platform.OS === 'android') return top === null ? 0 : Math.max(0, Math.round(frame.y + frame.height - top));
  return height;
}
