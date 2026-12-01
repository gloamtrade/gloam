import { View } from 'react-native';

/** The Gloam mark: an ink tile with its window in the top right. */
export function Mark({ size = 28, ink, paper }: { size?: number; ink: string; paper: string }) {
  const k = size / 140;
  return (
    <View style={{ width: size, height: size, borderRadius: 39.4 * k, backgroundColor: ink }}>
      <View
        style={{
          position: 'absolute',
          left: 65.6 * k,
          top: 17.5 * k,
          width: 52.5 * k,
          height: 52.5 * k,
          borderRadius: 15.3 * k,
          backgroundColor: paper,
        }}
      />
    </View>
  );
}
