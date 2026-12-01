import { useEffect, useState } from 'react';
import { Keyboard, Platform } from 'react-native';

/**
 * The iOS keyboard's height while it is up (0 when down), so a bottom tray can
 * sit above it; the tray's own layout transition animates the move. Android resizes
 * the window for the keyboard by itself, and the web has none.
 */
export function useKeyboardHeight() {
  const [height, setHeight] = useState(0);
  useEffect(() => {
    if (Platform.OS !== 'ios') return;
    const show = Keyboard.addListener('keyboardWillShow', (e) => setHeight(e.endCoordinates.height));
    const hide = Keyboard.addListener('keyboardWillHide', () => setHeight(0));
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);
  return height;
}
