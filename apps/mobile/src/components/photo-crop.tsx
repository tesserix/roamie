import { Image } from 'expo-image';
import { useMemo, useState } from 'react';
import { PanResponder, ScrollView, StyleSheet, View, useWindowDimensions } from 'react-native';

import { Button, Chip } from '@/components/ui';
import { Text } from '@/components/typography';
import { font, space, useColors } from '@/constants/theme';
import { adjust, type Handle, type Selection, whole } from '@/lib/photo-crop';

type Props = {
  image: { uri: string; width: number; height: number };
  bottom: number;
  cancel: () => void;
  apply: (selection: Selection) => Promise<void>;
};

export function PhotoCrop({ image, bottom, cancel, apply }: Props) {
  const c = useColors();
  const screen = useWindowDimensions();
  const scale = Math.min((screen.width - 56) / image.width, (screen.height * 0.44) / image.height);
  const w = image.width * scale;
  const h = image.height * scale;
  const [box, setBox] = useState<Selection>(whole);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  const left = box.left * w, top = box.top * h, right = box.right * w, end = box.bottom * h;
  // A responder owns the gesture state for its whole drag, across renders.
  const gestures = useMemo(() => {
    const drag = (handle: Handle) => {
      let dx = 0, dy = 0;
      return PanResponder.create({
        onStartShouldSetPanResponder: () => !busy,
        onPanResponderGrant: () => { dx = 0; dy = 0; },
        onPanResponderMove: (_, gesture) => {
          const x = (gesture.dx - dx) / w, y = (gesture.dy - dy) / h;
          dx = gesture.dx;
          dy = gesture.dy;
          setBox(current => adjust(current, handle, x, y));
        },
        onPanResponderTerminationRequest: () => false,
      }).panHandlers;
    };
    return { move: drag('move'), tl: drag('tl'), tr: drag('tr'), bl: drag('bl'), br: drag('br') };
  }, [busy, w, h]);

  async function save() {
    if (busy) return;
    setBusy(true);
    try { await apply(box); }
    catch { setFailed(true); setBusy(false); }
  }

  return (
    <ScrollView contentContainerStyle={{ padding: space.md, gap: space.md, paddingBottom: bottom }}>
      <Text accessibilityRole="header" style={[font.headline, { color: c.text }]}>Crop photo</Text>
      <Text style={[font.body, { color: c.muted }]}>Drag the corners around the text. Drag inside to move the selection.</Text>
      <View style={{ width: w, height: h, alignSelf: 'center', marginVertical: 18 }}>
        <Image source={{ uri: image.uri }} style={StyleSheet.absoluteFill} contentFit="contain" accessibilityLabel="Photo to crop" />
        <View style={[styles.shade, { top: 0, height: top, width: w }]} />
        <View style={[styles.shade, { top: end, bottom: 0, width: w }]} />
        <View style={[styles.shade, { top, width: left, height: end - top }]} />
        <View style={[styles.shade, { top, left: right, right: 0, height: end - top }]} />
        <View {...gestures.move} style={{ position: 'absolute', left, top, width: right - left, height: end - top, borderColor: 'white', borderWidth: 2 }} />
        {(['tl', 'tr', 'bl', 'br'] as const).map(handle => {
          const upper = handle.startsWith('t'), west = handle.endsWith('l');
          return (
            <View key={handle} {...gestures[handle]} accessible accessibilityRole="adjustable"
              accessibilityLabel={(upper ? 'Top' : 'Bottom') + (west ? ' left' : ' right') + ' corner'}
              accessibilityActions={[{ name: 'increment', label: 'Expand' }, { name: 'decrement', label: 'Shrink' }]}
              onAccessibilityAction={({ nativeEvent }) => {
                const d = nativeEvent.actionName === 'increment' ? 0.04 : -0.04;
                setBox(adjust(box, handle, west ? -d : d, upper ? -d : d));
              }}
              style={[styles.handle, { left: (west ? left : right) - 22, top: (upper ? top : end) - 22 }]}>
              <View style={[styles.dot, { backgroundColor: c.accent }]} />
            </View>
          );
        })}
      </View>
      {failed ? <Text accessibilityRole="alert" style={{ color: c.danger }}>Couldn’t crop the photo. Adjust the selection and try again.</Text> : null}
      <Button label="Translate selection" onPress={save} busy={busy} disabled={busy} />
      <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
        <Chip label="Cancel" onPress={() => { if (!busy) cancel(); }} />
        <Chip label="Reset" onPress={() => { if (!busy) setBox(whole); }} />
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  shade: { position: 'absolute', backgroundColor: 'rgba(0,0,0,0.55)' },
  handle: { position: 'absolute', width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  dot: { width: 19, height: 19, borderWidth: 3, borderColor: 'white', borderRadius: 10 },
});
