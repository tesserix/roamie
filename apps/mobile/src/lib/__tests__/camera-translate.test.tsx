import { expect, jest, test } from '@jest/globals';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { CameraTranslate } from '../../components/camera-translate';
import { translateSign } from '../api';

jest.mock('../voice', () => ({ stopSpeaking: jest.fn() }));
jest.mock('expo-image', () => ({ Image: () => null }));
jest.mock('expo-image-picker', () => ({ launchImageLibraryAsync: jest.fn(async () => ({ canceled: false, assets: [{ uri: 'file:///IMG_0001.HEIC', width: 3024, height: 4032, mimeType: 'image/heic' }] })) }));
jest.mock('expo-image-manipulator', () => {
  const image = { width: 1536, height: 2048, release: () => undefined, saveAsync: async () => ({ uri: 'file:///cache/photo.jpg', width: 1536, height: 2048, base64: '/9j/JPEG' }) };
  const context = { resize: () => context, renderAsync: async () => image, release: () => undefined };
  return { SaveFormat: { JPEG: 'jpeg' }, ImageManipulator: { manipulate: () => context } };
});
jest.mock('../api', () => ({ ApiError: class extends Error {}, translateSign: jest.fn(async () => ({ detected: 'ja', gist: 'Exit', lines: [], reviewRequired: true })) }));
jest.mock('../../components/ui', () => {
  const { Pressable, Text, View } = jest.requireActual<typeof import('react-native')>('react-native');
  const button = ({ label, onPress }: { label: string; onPress: () => void }) => <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress}><Text>{label}</Text></Pressable>;
  return { Badge: () => null, Icon: () => null, SpeakButton: () => null, Button: button, Chip: button, Message: ({ action }: { action: React.ReactNode }) => <View>{action}</View> };
});

test('uncertain photo text asks the traveller to check the original', async () => {
  await render(<CameraTranslate mine="en" bottom={0} />);
  await fireEvent.press(screen.getByRole('button', { name: 'Choose from photos' }));
  expect(await screen.findByText('Some text is uncertain. Check the original photo before relying on this translation.')).toBeTruthy();
  expect(screen.getByText('Exit')).toBeTruthy();
});

test('an iPhone HEIC photo is read as an upright JPEG', async () => {
  await render(<CameraTranslate mine="en" bottom={0} />);
  await fireEvent.press(screen.getByRole('button', { name: 'Choose from photos' }));
  expect(await screen.findByText('Exit')).toBeTruthy();
  expect(translateSign).toHaveBeenCalledWith('/9j/JPEG', 'image/jpeg', 'en', undefined, expect.any(AbortSignal));
});

test('the Original chip swaps the translated overlay for the photo itself', async () => {
  jest.mocked(translateSign).mockResolvedValueOnce({
    detected: 'vi',
    gist: 'A noodle menu',
    lines: [{ original: 'Phở gà', translation: 'Chicken pho', romanized: '', box: { x: 0.1, y: 0.1, w: 0.1, h: 0.06 } }],
  });
  await render(<CameraTranslate mine="en" bottom={0} />);
  await fireEvent.press(screen.getByRole('button', { name: 'Choose from photos' }));
  expect(await screen.findAllByText('Chicken pho')).toHaveLength(2);
  await fireEvent.press(screen.getByRole('button', { name: 'Original' }));
  expect(screen.getAllByText('Chicken pho')).toHaveLength(1);
  expect(screen.getByRole('button', { name: 'New photo' })).toBeTruthy();
});

jest.mock('../../components/language-picker', () => {
  const { Pressable, Text, View } = jest.requireActual<typeof import('react-native')>('react-native');
  return { LanguagePicker: ({ visible, onPick, onClose }: { visible: boolean; onPick: (code: string) => void; onClose: () => void }) =>
    visible ? <View>{['en', 'vi', 'hi', 'or'].map(code =>
      <Pressable key={code} accessibilityRole="button" accessibilityLabel={code} onPress={() => { onPick(code); onClose(); }}><Text>{code}</Text></Pressable>
    )}</View> : null };
});

test('one Vietnamese photo can be read in English, Hindi and Odia without recapture', async () => {
  const press = (name: string) => fireEvent.press(screen.getByRole('button', { name }));
  await render(<CameraTranslate mine="en" bottom={0} />);
  await press('From · Detect language');
  await press('vi');
  await press('Choose from photos');
  await screen.findByText('Exit');
  expect(translateSign).toHaveBeenLastCalledWith('/9j/JPEG', 'image/jpeg', 'en', 'vi', expect.any(AbortSignal));
  for (const [before, next] of [['English', 'hi'], ['Hindi', 'or']]) {
    await press('To · ' + before);
    await press(next);
    await screen.findByText('Exit');
    expect(translateSign).toHaveBeenLastCalledWith('/9j/JPEG', 'image/jpeg', next, 'vi', expect.any(AbortSignal));
  }
});

test('a delayed result never replaces a newer language selection', async () => {
  let finish!: (answer: Awaited<ReturnType<typeof translateSign>>) => void;
  jest.mocked(translateSign).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
    .mockResolvedValueOnce({ detected: 'vi', gist: 'निकास', lines: [] });
  await render(<CameraTranslate mine="en" bottom={0} />);
  const press = (name: string) => fireEvent.press(screen.getByRole('button', { name }));
  await press('Choose from photos');
  await screen.findByText('Reading the text…');
  await press('To · English');
  await press('hi');
  await screen.findByText('निकास');
  await act(async () => { finish({ detected: 'vi', gist: 'Exit', lines: [] }); });
  expect(screen.queryByText('Exit')).toBeNull();
  expect(screen.getByText('निकास')).toBeTruthy();
});

test('camera reports the detected language, readable translation and AI explanation', async () => {
  jest.mocked(translateSign).mockResolvedValueOnce({
    detected: 'or', gist: 'The passage introduces Odisha.',
    lines: [{ original: 'ଓଡ଼ିଶା', translation: 'Odisha', romanized: '', box: { x: 0, y: 0, w: 1, h: 0.2 } }],
    reviewRequired: true,
  });
  await render(<CameraTranslate mine="en" bottom={0} />);
  await fireEvent.press(screen.getByRole('button', { name: 'Choose from photos' }));
  expect(await screen.findByRole('button', { name: 'From · Odia (detected)' })).toBeTruthy();
  expect(screen.getByText('Odisha')).toBeTruthy();
  expect(screen.getByText('AI explanation')).toBeTruthy();
  expect(screen.getByText('The passage introduces Odisha.')).toBeTruthy();
});
