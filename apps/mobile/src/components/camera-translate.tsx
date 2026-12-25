import { Image } from 'expo-image';
import * as ImagePicker from 'expo-image-picker';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text as OverlayText, useWindowDimensions, View } from 'react-native';
import { Text } from '@/components/typography';

import { Badge, Button, Chip, Icon, Message, SpeakButton } from '@/components/ui';
import { font, lift, radius, space, useColors } from '@/constants/theme';
import { ApiError, type SignLine, translateSign } from '@/lib/api';
import { PhotoCrop } from '@/components/photo-crop';
import { LanguagePicker } from '@/components/language-picker';
import { stopSpeaking } from '@/lib/voice';
import { languageName } from '@/lib/languages';
import { type Photo, toJpeg } from '@/lib/photo';
import { type Selection, whole } from '@/lib/photo-crop';
import { placeLabels } from '@/lib/sign-layout';

type Read =
  | { status: 'reading'; retrying?: boolean }
  | { status: 'error'; message: string }
  | { status: 'ready'; detected: string; gist: string; lines: SignLine[]; reviewRequired?: boolean };

const PICK: ImagePicker.ImagePickerOptions = { mediaTypes: ['images'] };

function canOverlay(lines: SignLine[]) {
  return lines.length > 0 && lines.length <= 4 && lines.every(line =>
    line.original.length <= 48 && line.translation.trim().length > 0);
}

export function CameraTranslate({ mine, bottom }: { mine: string; bottom: number }) {
  const c = useColors();
  const { width, height } = useWindowDimensions();
  const [photo, setPhoto] = useState<Photo | null>(null);
  const [read, setRead] = useState<Read>({ status: 'reading' });
  const [cropFirst, setCropFirst] = useState(true);
  const [editing, setEditing] = useState<Pick<Photo, 'uri' | 'width' | 'height'> | null>(null);
  const [original, setOriginal] = useState<Pick<Photo, 'uri' | 'width' | 'height'> | null>(null);
  const [selection, setSelection] = useState<Selection>(whole);
  const recent = useRef(new Map<string, Awaited<ReturnType<typeof translateSign>>>());
  const [overlay, setOverlay] = useState(true);

  const [from, setFrom] = useState('');
  const [to, setTo] = useState(mine);
  const [picking, setPicking] = useState<'from' | 'to' | null>(null);
  const request = useRef<AbortController | null>(null);
  const taking = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; request.current?.abort(); stopSpeaking(); };
  }, []);

  async function take(camera: boolean) {
    if (taking.current) return;
    taking.current = true;
    stopSpeaking();
    try {
      await pickPhoto(camera);
    } catch {
      if (mounted.current) setRead({ status: 'error', message: 'Could not open the camera or photos. Please try again.' });
    } finally { taking.current = false; }
  }

  async function pickPhoto(camera: boolean) {
    let picked: ImagePicker.ImagePickerResult;
    if (camera) {
      const perm = await ImagePicker.requestCameraPermissionsAsync();
      if (!perm.granted) {
        setRead({ status: 'error', message: 'Roamie needs the camera to read signs. Turn it on in Settings, or choose a photo.' });
        return;
      }
      try {
        picked = await ImagePicker.launchCameraAsync(PICK);
      } catch {
        picked = await ImagePicker.launchImageLibraryAsync(PICK);
      }
    } else {
      picked = await ImagePicker.launchImageLibraryAsync(PICK);
    }
    const a = picked.canceled ? null : picked.assets[0];
    if (!a || !mounted.current) return;
    if (cropFirst && a.width > 0 && a.height > 0) {
      setEditing({ uri: a.uri, width: a.width, height: a.height });
      return;
    }
    let next: Photo;
    try {
      next = await toJpeg(a.uri);
    } catch {
      setPhoto(null);
      setRead({ status: 'error', message: "Roamie couldn't open that photo. Try another one." });
      return;
    }
    if (!mounted.current) return;
    const source = { uri: a.uri, width: next.width, height: next.height };
    if (cropFirst) {
      setEditing(source);
      return;
    }
    showPhoto(next, source);
  }

  function showPhoto(next: Photo, source: Pick<Photo, 'uri' | 'width' | 'height'>, crop = whole) {
    setOriginal(source);
    setSelection(crop);
    recent.current.clear();
    setEditing(null);
    setPhoto(next);
    setOverlay(true);
    void translate(next);
  }

  async function translate(p: Photo, target = to, source = from, refresh = false) {
    request.current?.abort();
    const key = source + '>' + target;
    if (refresh) recent.current.delete(key);
    const cached = recent.current.get(key);
    if (cached) {
      setOverlay(!cached.reviewRequired && canOverlay(cached.lines));
      setRead({ status: 'ready', ...cached });
      return;
    }
    const controller = new AbortController();
    request.current = controller;
    setRead({ status: 'reading' });
    try {
      const send = () => translateSign(p.base64, p.mimeType, target, source || undefined, controller.signal);
      let result: Awaited<ReturnType<typeof translateSign>>;
      try {
        result = await send();
      } catch (error) {
        if (controller.signal.aborted) return;
        if (!(error instanceof ApiError && error.retryable)) throw error;
        setRead({ status: 'reading', retrying: true });
        await new Promise<void>(resolve => setTimeout(resolve, 650));
        if (controller.signal.aborted) return;
        result = await send();
      }
      if (controller.signal.aborted) return;
      // Only small completed responses for this photo. Never retain image bytes here.
      if (!result.reviewRequired && recent.current.size >= 3) {
        const oldest = recent.current.keys().next().value;
        if (oldest !== undefined) recent.current.delete(oldest);
      }
      if (!result.reviewRequired) recent.current.set(key, result);
      setOverlay(!result.reviewRequired && canOverlay(result.lines));
      setRead({ status: 'ready', ...result });
    } catch (e) {
      if (controller.signal.aborted) return;
      setRead({ status: 'error', message: e instanceof ApiError ? e.message : 'Something went wrong. Please try again.' });
    }
  }

  const detected = read.status === 'ready' ? read.detected : '';
  const sourceLabel = from ? languageName(from) : detected ? languageName(detected) + ' (detected)' : 'Detect language';
  const languages = (
    <View style={styles.actions}>
      <Chip label={`From · ${sourceLabel}`} onPress={() => setPicking('from')} />
      <Chip label={`To · ${languageName(to)}`} icon="chevron.down" onPress={() => setPicking('to')} />
      <LanguagePicker
        visible={picking !== null}
        title={picking === 'from' ? 'Language in photo' : 'Translate into'}
        selected={picking === 'from' ? from : to}
        allowAuto={picking === 'from'}
        onClose={() => setPicking(null)}
        onPick={code => {
          const source = picking === 'from' ? code : from;
          const target = picking === 'to' ? code : to;
          setPicking(null);
          if (!target || (source === from && target === to)) return;
          stopSpeaking();
          setFrom(source);
          setTo(target);
          setOverlay(true);
          if (photo) void translate(photo, target, source);
        }}
      />
    </View>
  );

  if (editing) {
    return (
      <PhotoCrop image={editing} initial={editing === original ? selection : whole} bottom={bottom} cancel={() => setEditing(null)}
        apply={async crop => {
          const next = await toJpeg(editing.uri, crop === whole ? undefined : crop);
          if (mounted.current) showPhoto(next, editing, crop);
        }} />
    );
  }

  if (!photo) {
    return (
      <ScrollView contentContainerStyle={{ flexGrow: 1, gap: space.lg, padding: space.md, paddingBottom: bottom }}>
        {languages}
        <Message
          icon="text.viewfinder"
          title="Translate a photo"
          body={`Take a photo or choose a screenshot. Translate it into ${languageName(to)} and change languages anytime.`}
          action={
            <View style={{ gap: space.sm }}>
              <Chip label="Crop before translating" icon={cropFirst ? 'checkmark' : 'slider.horizontal.3'} selected={cropFirst} onPress={() => setCropFirst(v => !v)} />
              <Button label="Take a photo" icon="camera.fill" onPress={() => take(true)} />
              <Button label="Choose from photos" icon="photo.on.rectangle" kind="secondary" onPress={() => take(false)} />
            </View>
          }
        />
        {read.status === 'error' ? (
          <Text accessibilityRole="alert" style={[font.body, { color: c.danger, textAlign: 'center' }]}>
            {read.message}
          </Text>
        ) : null}
      </ScrollView>
    );
  }

  // Fit the photo to the column width, but never taller than half the screen.
  const maxW = width - space.md * 2;
  const scale = Math.min(maxW / photo.width, (height * 0.36) / photo.height);
  const w = photo.width * scale;
  const h = photo.height * scale;
  const ready = read.status === 'ready' ? read : null;
  const passage = ready?.lines.map(line => line.translation.trim()).filter(Boolean).join(' ');
  const labels = ready && overlay ? placeLabels(ready.lines, w, h) : [];

  return (
    <ScrollView contentContainerStyle={{ padding: space.md, gap: space.md, paddingBottom: bottom }}>
      {languages}
      {ready?.reviewRequired ? (
        <View accessibilityRole="alert" style={[styles.notice, { backgroundColor: c.warnSoft }]}>
          <Icon name="exclamationmark.triangle" size={18} color={c.warn} />
          <Text style={[font.caption, { color: c.warn, flex: 1 }]}>Some text is uncertain. Check the original photo before relying on this translation.</Text>
        </View>
      ) : null}
      <View style={[styles.frame, { width: w, height: h, borderColor: c.border }]}>
        <Image source={{ uri: photo.uri }} style={{ width: w, height: h }} contentFit="cover" accessibilityLabel="Your photo" />
        {labels.map(({ fontSize, ...box }, i) => (
          <View key={i} style={[styles.label, box, { backgroundColor: c.surface }]}>
            {/* Sized to the photo, so system text scaling would only push it past the label. */}
            <OverlayText allowFontScaling={false} adjustsFontSizeToFit minimumFontScale={0.6} numberOfLines={1} style={{ color: c.text, fontWeight: '600', fontSize }}>
              {ready?.lines[i].translation}
            </OverlayText>
          </View>
        ))}
        {read.status === 'reading' ? (
          <View style={styles.scrim}>
            <ActivityIndicator color="#FFFFFF" size="large" />
            <Text style={{ color: '#FFFFFF', fontWeight: '600', fontSize: 16 }}>{read.retrying ? 'Retrying translation…' : 'Reading the text…'}</Text>
          </View>
        ) : null}
      </View>

      <View style={styles.actions}>
        {ready && canOverlay(ready.lines) ? <Chip label={overlay ? "Original" : "Show translation"} icon="eye" selected={!overlay} onPress={() => setOverlay((o) => !o)} /> : null}
        {ready ? <Chip label="Retry" onPress={() => { stopSpeaking(); void translate(photo, to, from, true); }} /> : null}
        <Chip label="Crop" onPress={() => { stopSpeaking(); setEditing(original); }} />
        <Chip label="New photo" icon="camera.fill" onPress={() => take(true)} />
        <Chip label="Photos" icon="photo" onPress={() => take(false)} />
      </View>

      {read.status === 'error' ? (
        <Message
          icon="text.viewfinder"
          title={read.message}
          action={
            <View style={{ gap: space.sm }}>
              <Button label="Try again" onPress={() => translate(photo, to, from, true)} />
              <Button label="Choose language in photo" kind="secondary" onPress={() => setPicking('from')} />
            </View>
          }
        />
      ) : null}

      {ready ? (
        <>
          <Text accessibilityRole="header" style={[font.headline, { color: c.text }]}>
            {languageName(from || ready.detected)} → {languageName(to)}
          </Text>
          <View style={[styles.list, lift, { backgroundColor: c.surface }]}>
            <View style={styles.line}>
              <Text selectable style={[font.body, { color: c.text, flex: 1 }]}>{passage}</Text>
              {passage ? <SpeakButton text={passage} lang={to} id="sign-passage" tone="plain" /> : null}
            </View>
            <Text selectable style={[font.caption, { color: c.muted, paddingBottom: space.md }]}>
              {ready.lines.map(line => line.original).join(' ')}
            </Text>
            {ready.lines.some(line => line.romanized) ? (
              <Text selectable style={[font.caption, { color: c.muted, paddingBottom: space.md }]}>
                {ready.lines.map(line => line.romanized).filter(Boolean).join(' ')}
              </Text>
            ) : null}
          </View>
          {ready.gist.trim() ? (
            <View style={[styles.gist, lift, { backgroundColor: c.surface }]}>
              <Badge icon="lightbulb.fill" tint={c.accent} bg={c.accentSoft} size={36} />
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={[font.overline, { color: c.muted }]}>AI explanation</Text>
                <Text selectable style={[font.body, { color: c.text, fontSize: 17, fontWeight: '500' }]}>{ready.gist}</Text>
              </View>
              <SpeakButton text={ready.gist} lang={to} />
            </View>
          ) : null}
        </>
      ) : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  frame: { alignSelf: 'center', borderRadius: radius.lg, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden' },
  label: { position: 'absolute', borderRadius: 4, paddingHorizontal: 4, alignItems: 'center', justifyContent: 'center' },
  actions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: space.sm },
  notice: { flexDirection: 'row', alignItems: 'center', gap: space.sm, padding: 12, borderRadius: radius.md },
  scrim: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: 'rgba(16,24,40,0.55)',
    alignItems: 'center',
    justifyContent: 'center',
    gap: space.sm,
  },
  gist: { flexDirection: 'row', alignItems: 'center', gap: 12, borderRadius: radius.lg, padding: space.md },
  list: { borderRadius: radius.lg, paddingHorizontal: space.md },
  line: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingVertical: 12 },
});
