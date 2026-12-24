import { useEffect, useRef, useState } from 'react';
import { Alert, PixelRatio, Platform, Linking, Pressable, ScrollView, View } from 'react-native';
import { Image } from 'expo-image';
import { captureRef } from 'react-native-view-shot';
import { File } from 'expo-file-system';
import { Text, TextInput } from './typography';
import { Button, Chip } from './ui';
import { font, useColors } from '@/constants/theme';
import { apiRequest } from '@/lib/trip-api';
import { shareFile } from '@/lib/trip-media';
import type { Trip } from '@/lib/trips';

type Artwork = { uri: string; credit: string };
type WikiPage = { thumbnail?: { source?: string }; pageimage?: string };
export function destinationArtwork(page?: WikiPage): Artwork | null {
  const uri = page?.thumbnail?.source;
  if (
    !uri ||
    !page?.pageimage ||
    !/^https:\/\/(thumb|upload)\.wikimedia\.org\/wikipedia\/commons\//.test(uri) ||
    !/[.]jpe?g$/i.test(page.pageimage)
  )
    return null;
  return {
    uri,
    credit: 'https://commons.wikimedia.org/wiki/File:' + encodeURIComponent(page.pageimage),
  };
}

export function DestinationCover({ name, photo }: { name: string; photo?: string }) {
  const [art, setArt] = useState<Artwork | null>(null);
  const [message, setMessage] = useState('');
  const task = useRef<AbortController | null>(null);
  useEffect(() => () => task.current?.abort(), []);
  const c = useColors();
  async function find() {
    if (task.current) return;
    const controller = new AbortController();
    task.current = controller;
    const timer = setTimeout(() => controller.abort(), 8000);
    setMessage('Finding a photo…');
    try {
      const response = await fetch(
        'https://en.wikipedia.org/w/api.php?action=query&format=json&formatversion=2&prop=pageimages&piprop=name%7Cthumbnail&pithumbsize=900&pilicense=free&redirects=1&titles=' +
          encodeURIComponent(name),
        { signal: controller.signal, credentials: 'omit' },
      );
      const result = response.ok ? destinationArtwork((await response.json()).query?.pages?.[0]) : null;
      if (!result) throw new Error();
      setArt(result);
      setMessage('');
    } catch {
      setMessage('No destination photo available. Choose your own in Memories.');
    } finally {
      clearTimeout(timer);
      task.current = null;
    }
  }
  const uri = art?.uri ?? photo;
  return (
    <View style={{ gap: 8 }}>
      {uri ? (
        <Image
          source={uri}
          style={{ width: '100%', aspectRatio: 1.85, borderRadius: 22 }}
          contentFit="cover"
          accessibilityLabel={art ? 'Wikipedia photo for ' + name : 'Your trip cover'}
          onError={() => {
            setArt(null);
            setMessage('Photo unavailable.');
          }}
        />
      ) : null}
      {art ? (
        <Pressable
          accessibilityRole="link"
          onPress={() =>
            void Linking.openURL(art.credit).catch(() => setMessage('Could not open photo credit.'))
          }
          style={{ minHeight: 44, justifyContent: 'center' }}
        >
          <Text style={[font.caption, { color: c.accent }]}>
            Wikimedia Commons · Photo credit and licence ↗
          </Text>
        </Pressable>
      ) : (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Find a destination photo"
          accessibilityHint="Search Wikipedia using only the destination name"
          onPress={() => void find()}
          style={{
            minHeight: 46,
            justifyContent: 'center',
            alignItems: 'center',
            borderRadius: 14,
            backgroundColor: c.accentSoft,
          }}
        >
          <Text style={[font.caption, { color: c.accent }]}>Find a photo of {name} on Wikipedia</Text>
        </Pressable>
      )}
      {message ? (
        <Text accessibilityLiveRegion="polite" style={{ color: c.muted }}>
          {message}
        </Text>
      ) : null}
    </View>
  );
}

type PublicImage = { id: string; license: string; mature: boolean };
export function postcardPhotos(rows: PublicImage[]) {
  return rows
    .filter(
      (row) =>
        row?.mature === false &&
        ['cc0', 'pdm'].includes(row.license) &&
        /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(row.id),
    )
    .slice(0, 8)
    .map((row) => ({
      uri: 'https://api.openverse.org/v1/images/' + row.id + '/thumb/',
      id: 'public-' + row.id,
      credit: 'https://openverse.org/image/' + row.id,
      caption: '',
    }));
}

export function cardSize(width: number, height: number, density: number) {
  const scale = Math.min(960 / width, 1800 / height) / density;
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

export function TripPostcard({ trip, day, addPhotos }: { trip: Trip; day?: number; addPhotos?: () => void }) {
  const c = useColors();
  const [note, setNote] = useState('');
  const [selected, setSelected] = useState('');
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState('');
  const [saved, setSaved] = useState('');
  const [night, setNight] = useState(false);
  const [publicPhotos, setPublicPhotos] = useState<ReturnType<typeof postcardPhotos>>([]);
  const [loaded, setLoaded] = useState('');
  const choices = [...trip.photos, ...publicPhotos];
  const photo = choices.find((p) => p.id === selected) ?? choices[0];
  const credit = publicPhotos.find((p) => p.id === photo?.id)?.credit;
  const awaitingPhoto = !!photo && loaded !== photo.uri;

  const view = useRef<View>(null);
  const size = useRef({ width: 0, height: 0 });
  const task = useRef<AbortController | null>(null);
  useEffect(() => () => task.current?.abort(), []);
  const path = '/v1/trips/' + encodeURIComponent(trip.id) + '/postcard';
  const stop = day === undefined ? undefined : trip.days[day];
  const destination = stop?.destination ?? trip.destinationDetails?.name ?? trip.destination;
  const searchName =
    trip.stays?.find((s) => s.destination.label === destination)?.destination.name ?? destination;
  async function run(label: string, fn: (signal: AbortSignal) => Promise<string>) {
    if (task.current) return;
    const controller = new AbortController();
    task.current = controller;
    setBusy(label);
    setMessage('');
    try {
      const msg = await fn(controller.signal);
      if (!controller.signal.aborted) setMessage(msg);
    } catch (e) {
      if (controller.signal.aborted) setMessage('Request cancelled or timed out. Please try again.');
      else setMessage(e instanceof Error ? e.message : 'Please try again.');
    } finally {
      task.current = null;
      setBusy('');
    }
  }
  const capture = () => {
    if (awaitingPhoto) throw new Error('Wait for the photo or choose a different one.');
    const { width, height } = size.current;
    if (!width || !height) throw new Error('Wait for the postcard to appear.');
    const dimensions = cardSize(width, height, Platform.OS === 'ios' ? PixelRatio.get() : 1);
    return captureRef(view, { format: 'jpg', quality: 0.85, ...dimensions, result: 'tmpfile' });
  };
  function upload() {
    Alert.alert(
      'Save a private postcard?',
      'The finished card, including its photo and words, replaces this trip’s cloud copy in Mumbai for 30 days. Your original stays on this phone.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Save privately',
          onPress: () =>
            void run('Saving…', async (signal) => {
              const file = new File(await capture());
              try {
                if (file.size > 1000000) throw new Error('Try a simpler photo or a shorter caption.');
                const image = await file.base64();
                await apiRequest(path, { image }, (r) => r.json(), 18000, signal, 'PUT');
                setSaved('');
                return 'Saved privately for 30 days.';
              } finally {
                if (file.exists) file.delete();
              }
            }),
        },
      ],
    );
  }
  const ink = night ? '#ffe7b7' : '#123e3b';
  return (
    <View style={{ gap: 12 }}>
      <Text accessibilityRole="header" style={[font.title, { color: c.text }]}>
        Make a postcard
      </Text>
      <View
        collapsable={false}
        ref={view}
        onLayout={(event) => {
          size.current = event.nativeEvent.layout;
        }}
        style={{ padding: 14, gap: 12, backgroundColor: night ? '#122e42' : '#fff2d8', borderRadius: 4 }}
      >
        {stop && day !== undefined ? (
          <Text
            style={{ color: ink, fontWeight: '700', letterSpacing: 1 }}
          >{`DAY ${day + 1} · ${destination}`}</Text>
        ) : null}
        {photo ? (
          <Image
            key={photo.uri}
            onLoad={() => setLoaded(photo.uri)}
            onError={() => {
              setLoaded('');
              setMessage('This photo could not load. Choose another one.');
            }}
            source={photo.uri}
            contentFit="cover"
            accessibilityLabel="Postcard photo"
            style={{ width: '100%', aspectRatio: 1.35 }}
          />
        ) : (
          <View
            style={{
              height: 152,
              overflow: 'hidden',
              backgroundColor: night ? '#223e62' : '#ffd8a6',
              borderRadius: 6,
            }}
          >
            <View
              style={{
                position: 'absolute',
                right: '16%',
                top: 18,
                width: 66,
                height: 66,
                borderRadius: 33,
                backgroundColor: night ? '#ffedbe' : '#f67b58',
              }}
            />
            <View
              style={{
                position: 'absolute',
                bottom: -100,
                left: '-10%',
                width: '85%',
                height: 190,
                borderRadius: 100,
                backgroundColor: night ? '#54708c' : '#8bb8ac',
                transform: [{ rotate: '12deg' }],
              }}
            />
            <View
              style={{
                position: 'absolute',
                bottom: -117,
                right: '-12%',
                width: '98%',
                height: 184,
                borderRadius: 100,
                backgroundColor: night ? '#112a44' : '#22635f',
                transform: [{ rotate: '-9deg' }],
              }}
            />
          </View>
        )}
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
          <Text style={{ fontWeight: '700', fontSize: 11, letterSpacing: 2, color: ink }}>
            GREETINGS FROM
          </Text>
          <View
            style={{
              padding: 7,
              borderWidth: 1,
              borderStyle: 'dashed',
              borderColor: ink,
              transform: [{ rotate: '-5deg' }],
            }}
          >
            <Text style={{ color: ink, fontSize: 11, fontWeight: '700' }}>
              {stop?.date ?? trip.startDate.slice(0, 4)} ✈
            </Text>
          </View>
        </View>
        <Text
          style={{
            color: ink,
            fontFamily: Platform.OS === 'ios' ? 'Georgia' : 'serif',
            fontWeight: '700',
            fontSize: 32,
          }}
        >
          {searchName}
        </Text>
        <Text style={{ fontSize: 17, lineHeight: 24, color: ink, fontStyle: 'italic' }}>
          {note.trim() || photo?.caption || trip.title}
        </Text>
      </View>
      {credit ? (
        <Pressable
          accessibilityRole="link"
          style={{ minHeight: 44, justifyContent: 'center' }}
          onPress={() =>
            void Linking.openURL(credit).catch(() => setMessage('Could not open photo details.'))
          }
        >
          <Text style={{ color: c.accent }}>Check photo and licence on Openverse ↗</Text>
        </Pressable>
      ) : null}
      {addPhotos ? <Button icon="photo" label="Add my photos" disabled={!!busy} onPress={addPhotos} /> : null}
      <Button
        label="Browse destination photos"
        kind="secondary"
        disabled={!!busy}
        onPress={() =>
          void run('Looking for photos…', async (signal) => {
            const timer = setTimeout(() => task.current?.abort(), 9000);
            try {
              const response = await fetch(
                'https://api.openverse.org/v1/images/?license=cc0,pdm&category=photograph&aspect_ratio=wide&page_size=8&q=' +
                  encodeURIComponent(searchName),
                { signal, credentials: 'omit' },
              );
              const photos = response.ok ? postcardPhotos((await response.json()).results ?? []) : [];
              if (!photos.length) return 'No public photos available. Choose your own above.';
              setPublicPhotos(photos);
              setSelected(photos[0].id);
              return 'Choose a photo. Confirm the location and licence before sharing.';
            } finally {
              clearTimeout(timer);
            }
          })
        }
      />
      <Text style={[font.caption, { color: c.muted }]}>
        Search Openverse by destination for CC0 and public domain photos.
      </Text>
      {choices.length > 1 ? (
        <ScrollView horizontal contentContainerStyle={{ gap: 10 }}>
          {choices.map((p, i) => (
            <Pressable
              key={p.id}
              disabled={!!busy}
              accessibilityRole="button"
              accessibilityLabel={'Postcard photo ' + (i + 1)}
              accessibilityState={{ selected: photo.id === p.id }}
              onPress={() => setSelected(p.id)}
              style={{
                borderWidth: 3,
                borderRadius: 12,
                padding: 2,
                borderColor: photo.id === p.id ? c.accent : c.border,
              }}
            >
              <Image source={p.uri} style={{ width: 66, height: 66, borderRadius: 8 }} />
            </Pressable>
          ))}
        </ScrollView>
      ) : null}
      <View style={{ flexDirection: 'row', gap: 10 }}>
        <Chip label="Sunlight" selected={!night} onPress={() => setNight(false)} />
        <Chip label="Midnight" selected={night} onPress={() => setNight(true)} />
      </View>
      <TextInput
        accessibilityLabel="Postcard note"
        value={note}
        editable={!busy}
        multiline
        maxLength={140}
        onChangeText={setNote}
        placeholder="A moment to remember…"
        placeholderTextColor={c.muted}
        style={[
          font.body,
          {
            color: c.text,
            minHeight: 64,
            borderRadius: 14,
            padding: 14,
            borderColor: c.border,
            borderWidth: 1,
          },
        ]}
      />
      <Text style={[font.caption, { color: c.muted }]}>
        Gemini uses the destination and your typed note only. Edit the line before sharing.
      </Text>
      <Button
        label="Suggest a caption"
        kind="secondary"
        disabled={!!busy}
        onPress={() =>
          void run('Writing…', async (signal) => {
            const result = await apiRequest<{ caption: string }>(
              '/v1/memories/caption',
              { destination, note },
              (r) => r.json(),
              22000,
              signal,
            );
            setNote(result.caption);
            return '';
          })
        }
      />
      <Button
        label="Share postcard"
        disabled={!!busy || awaitingPhoto}
        onPress={() =>
          void run('Preparing…', async () => {
            const file = new File(await capture());
            try {
              await shareFile(file.uri, 'image/jpeg');
            } finally {
              if (file.exists) file.delete();
            }
            return '';
          })
        }
      />
      <Button
        label="Save private cloud copy"
        kind="secondary"
        disabled={!!busy || awaitingPhoto}
        onPress={upload}
      />
      <Button
        label="View saved postcard"
        kind="secondary"
        disabled={!!busy}
        onPress={() =>
          void run('Opening…', async (signal) => {
            const result = await apiRequest<{ image: string }>(
              path,
              undefined,
              (r) => r.json(),
              15000,
              signal,
              'GET',
            );
            setSaved('data:image/jpeg;base64,' + result.image);
            return '';
          })
        }
      />
      {saved ? (
        <>
          <Image
            source={saved}
            cachePolicy="none"
            contentFit="contain"
            style={{ height: 330, width: '100%' }}
            accessibilityLabel="Saved cloud postcard"
          />
          <Button
            label="Delete cloud copy"
            disabled={!!busy}
            kind="secondary"
            onPress={() =>
              Alert.alert('Delete cloud copy?', 'Your local photos will stay on this phone.', [
                { text: 'Cancel', style: 'cancel' },
                {
                  text: 'Delete',
                  style: 'destructive',
                  onPress: () =>
                    void run('Removing…', async (signal) => {
                      await apiRequest(path, undefined, (r) => r.json(), 12000, signal, 'DELETE');
                      setSaved('');
                      return 'Cloud copy removed.';
                    }),
                },
              ])
            }
          />
        </>
      ) : null}
      {busy || message ? (
        <Text accessibilityLiveRegion="polite" style={{ color: c.text }}>
          {busy || message}
        </Text>
      ) : null}
    </View>
  );
}
