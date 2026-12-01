import { router } from 'expo-router';
import { useMemo, useState } from 'react';
import { ScrollView, SectionList, TextInput, View } from 'react-native';
import Animated, { FadeIn } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useActivity } from '@/activity';
import { GlassFill } from '@/components/Glass';
import { Icon } from '@/components/Icon';
import { MoveRow } from '@/components/MoveRow';
import { Press } from '@/components/Press';
import { T } from '@/components/T';
import type { Move } from '@/data/mock';
import { dayLabel } from '@/data/time';
import { ReceiptTray } from '@/flows/ReceiptTray';
import { useSession } from '@/session';
import { font, usePalette } from '@/theme';

type Filter = 'all' | Move['kind'];

const FILTERS: { value: Filter; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'in', label: 'Received' },
  { value: 'out', label: 'Sent' },
  { value: 'add', label: 'Added' },
  { value: 'cashout', label: 'Cashed out' },
];

/** Every payment, newest first, a section per day. Tap one for its receipt. */
export default function History() {
  const p = usePalette();
  const insets = useSafeAreaInsets();
  const { moves } = useActivity();
  const { hidden, setHidden } = useSession();
  const [filter, setFilter] = useState<Filter>('all');
  const [query, setQuery] = useState('');
  const [receipt, setReceipt] = useState<Move | null>(null);

  const sections = useMemo(() => {
    const q = query.trim().toLowerCase().replace(/^@/, '');
    const shown = moves
      .filter((m) => filter === 'all' || m.kind === filter)
      .filter((m) => !q || m.who.toLowerCase().includes(q) || (m.note ?? '').toLowerCase().includes(q))
      .sort((a, b) => b.at - a.at);
    const out: { title: string; data: Move[] }[] = [];
    for (const m of shown) {
      const title = dayLabel(m.at);
      const last = out[out.length - 1];
      if (last && last.title === title) last.data.push(m);
      else out.push({ title, data: [m] });
    }
    return out;
  }, [moves, filter, query]);

  return (
    <View style={{ flex: 1, backgroundColor: p.bg, paddingTop: insets.top + 10 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 22, height: 44 }}>
        <Press haptic="select" onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))} accessibilityLabel="Back" style={{ width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' }}>
          <GlassFill radius={20} interactive />
          <View>
            <Icon name="back" size={20} color={p.text} />
          </View>
        </Press>
        <T size={18} weight="bold">
          History
        </T>
        <Press haptic="select" onPress={() => setHidden(!hidden)} accessibilityLabel={hidden ? 'Show amounts' : 'Hide amounts'} style={{ width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' }}>
          <GlassFill radius={20} interactive />
          <View>
            <Icon name={hidden ? 'eyeOff' : 'eye'} size={20} color={p.text} />
          </View>
        </Press>
      </View>

      <View style={{ paddingHorizontal: 22, marginTop: 14 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, height: 44, borderRadius: 22, paddingHorizontal: 14, backgroundColor: p.surface }}>
          <Icon name="search" size={18} color={p.textFaint} />
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder="Search names or notes"
            placeholderTextColor={p.textFaint}
            autoCapitalize="none"
            autoCorrect={false}
            style={{ flex: 1, height: 44, fontFamily: font.regular, fontSize: 16, color: p.text }}
          />
          {query ? (
            <Press haptic="select" onPress={() => setQuery('')} accessibilityLabel="Clear search">
              <Icon name="close" size={16} color={p.textSoft} />
            </Press>
          ) : null}
        </View>
      </View>

      <View>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ paddingHorizontal: 22, gap: 8, paddingVertical: 14 }}>
          {FILTERS.map((f) => {
            const on = f.value === filter;
            return (
              <Press
                key={f.value}
                haptic="select"
                onPress={() => setFilter(f.value)}
                accessibilityRole="button"
                accessibilityState={{ selected: on }}
                style={{ height: 34, paddingHorizontal: 14, borderRadius: 17, alignItems: 'center', justifyContent: 'center', backgroundColor: on ? p.ink : p.surface }}>
                <T size={14} weight="medium" tone={on ? 'onInk' : 'soft'}>
                  {f.label}
                </T>
              </Press>
            );
          })}
        </ScrollView>
      </View>

      <SectionList
        sections={sections}
        keyExtractor={(m) => m.id}
        stickySectionHeadersEnabled={false}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ paddingHorizontal: 22, paddingBottom: insets.bottom + 40 }}
        renderSectionHeader={({ section }) => (
          <T size={14} weight="medium" tone="soft" style={{ marginTop: 14, marginBottom: 2 }}>
            {section.title}
          </T>
        )}
        renderItem={({ item }) => (
          <Animated.View entering={FadeIn.duration(220)}>
            <MoveRow move={item} sealed={hidden} clock onPress={() => setReceipt(item)} />
          </Animated.View>
        )}
        ListEmptyComponent={
          <View style={{ alignItems: 'center', paddingTop: 60, gap: 6 }}>
            <T size={16} weight="medium">
              {moves.length === 0 ? 'No payments yet' : 'Nothing here'}
            </T>
            <T size={14} tone="soft" style={{ textAlign: 'center' }}>
              {moves.length === 0 ? 'Only you will see them here.' : 'Try another filter or search.'}
            </T>
          </View>
        }
      />

      {receipt ? <ReceiptTray move={receipt} sealed={hidden} onClose={() => setReceipt(null)} /> : null}
    </View>
  );
}
