/**
 * A TextInput that is not controlled, for fields where a lost letter matters
 * (addresses, @names, links, recovery words). Under the new architecture a
 * controlled input can drop fast keystrokes while JS is busy, and RN syncs a
 * changing defaultValue just like a value, so this reads `text` once, when it
 * mounts. To put text in from code (paste, a pick), change its `key` too so it
 * mounts again holding that text.
 */
import { useState } from 'react';
import { TextInput, type TextInputProps } from 'react-native';

type Props = Omit<TextInputProps, 'value' | 'defaultValue'> & { text: string };

export function FreeInput({ text, ...rest }: Props) {
  const [start] = useState(text);
  return <TextInput maxFontSizeMultiplier={1.5} defaultValue={start} {...rest} />;
}
