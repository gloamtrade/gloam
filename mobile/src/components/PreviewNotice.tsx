import { View } from 'react-native';

import { Icon } from '@/components/Icon';
import { T } from '@/components/T';
import { usePalette } from '@/theme';

/** Shown in place of a real address or action while money is still sample data. */
export function PreviewNotice({ title, sub }: { title: string; sub: string }) {
  const p = usePalette();
  return (
    <View style={{ flexDirection: 'row', gap: 12, padding: 14, borderRadius: 18, backgroundColor: p.surface, marginTop: 14 }}>
      <View style={{ width: 36, height: 36, borderRadius: 18, backgroundColor: p.surfaceRaised, alignItems: 'center', justifyContent: 'center' }}>
        <Icon name="clock" size={18} color={p.text} />
      </View>
      <View style={{ flex: 1, gap: 2 }}>
        <T size={16} weight="medium">
          {title}
        </T>
        <T size={14} tone="soft">
          {sub}
        </T>
      </View>
    </View>
  );
}
