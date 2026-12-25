import { Image } from 'expo-image';
import { useMemo, useState } from 'react';
import { PanResponder, ScrollView, StyleSheet, View, useWindowDimensions } from 'react-native';

import { Button, Chip } from '@/components/ui';
import { Text } from '@/components/typography';
import { font, space, useColors } from '@/constants/theme';
import { adjust, dragSelection, type Handle, type Selection, whole } from '@/lib/photo-crop';

type Props = {
  image: { uri: string; width: number; height: number };
  bottom: number;
  initial?: Selection;
  cancel: () => void;
  apply: (selection: Selection) => Promise<void>;
};

export function PhotoCrop({ image, bottom, initial = whole, cancel, apply }: Props) {
  const c = useColors();
  const screen = useWindowDimensions();
  const [available, setAvailable] = useState(screen.width - 2 * space.md);
  const scale = Math.min(Math.max(1, available - 44) / image.width, (screen.height * 0.4) / image.height);
  const w = image.width * scale;
  const h = image.height * scale;
  const [{ box, anchor }, setCrop] = useState<{ box: Selection; anchor: Selection | null }>({ box: initial, anchor: null });
  const setBox = (next: Selection) => setCrop({ box: next, anchor: null });
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  const left = box.left * w, top = box.top * h, right = box.right * w, end = box.bottom * h;
  // A responder owns the gesture state for its whole drag, across renders.
  const gestures = useMemo(() => {
    const finish = () => setCrop(current => ({ box: current.box, anchor: null }));
    const drag = (handle: Handle) => PanResponder.create({
      onStartShouldSetPanResponder: () => !busy,
      onPanResponderGrant: () => setCrop(current => ({ ...current, anchor: current.box })),
      onPanResponderMove: (_, { dx, dy, numberActiveTouches }) => {
        if (numberActiveTouches !== 1) return;
        setCrop(current => current.anchor ? {
          anchor: current.anchor,
          box: dragSelection(current.anchor, handle, w, h)(dx, dy),
        } : current);
      },
      onPanResponderRelease: finish,
      onPanResponderTerminate: finish,
      onPanResponderTerminationRequest: () => false,
    }).panHandlers;
    return { move: drag('move'), tl: drag('tl'), tr: drag('tr'), bl: drag('bl'), br: drag('br') };
  }, [busy, w, h]);

  async function save() {
    if (busy) return;
    setBusy(true);
    try { await apply(box); }
    catch { setFailed(true); setBusy(false); }
  }

  return (
    <ScrollView scrollEnabled={!anchor} bounces={false} contentContainerStyle={{ padding: space.md, gap: space.md, paddingBottom: bottom }}>
      <Text accessibilityRole="header" style={[font.headline, { color: c.text }]}>Crop photo</Text>
      <Text style={[font.body, { color: c.muted }]}>Drag the corners to fit the text. Drag inside to move.</Text>
      <View onLayout={event => setAvailable(event.nativeEvent.layout.width)}
        style={{ height: h + 44, alignItems: 'center', justifyContent: 'center' }}>
        <View style={{ width: w + 44, height: h + 44 }}>
          <View pointerEvents="none" style={{ position: 'absolute', top: 22, left: 22, width: w, height: h }}>
            <Image source={{ uri: image.uri }} style={StyleSheet.absoluteFill} contentFit="contain" accessibilityLabel="Photo to crop" />
            <View style={[styles.shade, { top: 0, height: top, width: w }]} />
            <View style={[styles.shade, { top: end, bottom: 0, width: w }]} />
            <View style={[styles.shade, { top, width: left, height: end - top }]} />
            <View style={[styles.shade, { top, left: right, right: 0, height: end - top }]} />
          </View>
          <View {...gestures.move} style={{ position: 'absolute', left: left + 22, top: top + 22, width: right - left, height: end - top, borderColor: 'white', borderWidth: 2 }} />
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
                style={[styles.handle, { left: west ? left : right, top: upper ? top : end }]}>
                <View style={[styles.dot, { backgroundColor: c.accent }]} />
              </View>
            );
          })}
        </View>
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
