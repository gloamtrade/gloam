import QRCode from 'qrcode';
import { useMemo } from 'react';
import { View } from 'react-native';
import Svg, { Circle, Rect } from 'react-native-svg';

import { Mark } from '@/components/Mark';

/** A QR code drawn as soft dots with rounded finder squares and the mark in the middle. */
export function QR({ value, size, ink, paper }: { value: string; size: number; ink: string; paper: string }) {
  const { n, cells } = useMemo(() => {
    const qr = QRCode.create(value, { errorCorrectionLevel: 'H' });
    const count = qr.modules.size;
    const on: [number, number][] = [];
    for (let y = 0; y < count; y++) for (let x = 0; x < count; x++) if (qr.modules.get(x, y)) on.push([x, y]);
    return { n: count, cells: on };
  }, [value]);

  const c = size / n;
  const inFinder = (x: number, y: number) => (x < 7 && y < 7) || (x >= n - 7 && y < 7) || (x < 7 && y >= n - 7);
  const hole = Math.floor(n * 0.36) | 1;
  const lo = (n - hole) / 2;
  const inHole = (x: number, y: number) => x >= lo && x < lo + hole && y >= lo && y < lo + hole;
  const finders: [number, number][] = [
    [0, 0],
    [n - 7, 0],
    [0, n - 7],
  ];

  return (
    <View style={{ width: size, height: size }}>
      <Svg width={size} height={size}>
        {cells
          .filter(([x, y]) => !inFinder(x, y) && !inHole(x, y))
          .map(([x, y]) => (
            <Circle key={`${x}-${y}`} cx={(x + 0.5) * c} cy={(y + 0.5) * c} r={c * 0.42} fill={ink} />
          ))}
        {finders.map(([fx, fy]) => (
          <Rect key={`o${fx}${fy}`} x={(fx + 0.5) * c} y={(fy + 0.5) * c} width={6 * c} height={6 * c} rx={2 * c} fill="none" stroke={ink} strokeWidth={c} />
        ))}
        {finders.map(([fx, fy]) => (
          <Rect key={`i${fx}${fy}`} x={(fx + 2) * c} y={(fy + 2) * c} width={3 * c} height={3 * c} rx={c} fill={ink} />
        ))}
      </Svg>
      <View style={{ position: 'absolute', left: 0, top: 0, width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
        <Mark size={hole * c * 0.62} ink={ink} paper={paper} />
      </View>
    </View>
  );
}
