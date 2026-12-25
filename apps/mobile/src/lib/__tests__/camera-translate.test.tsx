import { expect, jest, test } from '@jest/globals';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { CameraTranslate } from '../../components/camera-translate';
import { ApiError, translateSign } from '../api';

jest.mock('../voice', () => ({ stopSpeaking: jest.fn() }));
jest.mock('expo-image', () => ({ Image: () => null }));
jest.mock('expo-image-picker', () => ({
  requestCameraPermissionsAsync: jest.fn(async () => ({ granted: true })),
  launchCameraAsync: jest.fn(async () => ({ canceled: false, assets: [{ uri: 'file:///camera.jpg', width: 1920, height: 1080 }] })),
  launchImageLibraryAsync: jest.fn(async () => ({ canceled: false, assets: [{ uri: 'file:///IMG_0001.HEIC', width: 3024, height: 4032, mimeType: 'image/heic' }] })) }));
jest.mock('expo-image-manipulator', () => {
  return { SaveFormat: { JPEG: 'jpeg' }, ImageManipulator: { manipulate: () => {
    let cropped = false;
    const image = { width: 1536, height: 2048, release: () => undefined, saveAsync: async () => ({ uri: 'file:///cache/photo.jpg', width: 1536, height: 2048, base64: cropped ? 'CROP' : '/9j/JPEG' }) };
    const context = { crop: () => { cropped = true; return context; }, resize: () => context, renderAsync: async () => image, release: () => undefined };
    return context;
  } } };
});
jest.mock('../api', () => ({ ApiError: class extends Error {}, translateSign: jest.fn(async () => ({ detected: 'ja', gist: 'Exit', lines: [{ original: '出口', translation: 'Way out', romanized: '', box: { x: 0, y: 0, w: 1, h: 0.1 } }], reviewRequired: false })) }));
jest.mock('../../components/ui', () => {
  const { Pressable, Text, View } = jest.requireActual<typeof import('react-native')>('react-native');
  const button = ({ label, onPress }: { label: string; onPress: () => void }) => <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress}><Text>{label}</Text></Pressable>;
  return { Badge: () => null, Icon: () => null, SpeakButton: ({ text, lang, studioVoice }: { text: string; lang: string; studioVoice?: boolean }) =>
    <View testID="reader" accessibilityLabel={JSON.stringify({ text, lang, studioVoice })} />, Button: button, Chip: button, Message: ({ action }: { action: React.ReactNode }) => <View>{action}</View> };
});

test('uncertain photo text asks the traveller to check the original', async () => {
  jest.mocked(translateSign).mockResolvedValueOnce({ detected: 'ja', gist: 'Exit', lines: [{ original: '出口', translation: 'Way out', romanized: '', box: { x: 0, y: 0, w: 1, h: 0.1 } }], reviewRequired: true });
  await render(<CameraTranslate mine="en" bottom={0} />);
  await fireEvent.press(screen.getByRole('button', { name: 'Choose from photos' }));
  await fireEvent.press(screen.getByRole('button', { name: 'Translate selection' }));
  expect(await screen.findByText('Some text is uncertain. Check the original photo before relying on this translation.')).toBeTruthy();
  expect(screen.getByText('Exit')).toBeTruthy();
});

test('an iPhone HEIC photo is read as an upright JPEG', async () => {
  await render(<CameraTranslate mine="en" bottom={0} />);
  await fireEvent.press(screen.getByRole('button', { name: 'Choose from photos' }));
  await fireEvent.press(screen.getByRole('button', { name: 'Translate selection' }));
  expect(await screen.findByText('Exit')).toBeTruthy();
  expect(translateSign).toHaveBeenCalledWith('/9j/JPEG', 'image/jpeg', 'en', undefined, expect.any(AbortSignal));
});

test('a short sign appears once below the unchanged photo with no overlay controls', async () => {
  jest.mocked(translateSign).mockResolvedValueOnce({
    detected: 'vi',
    gist: 'A noodle menu',
    lines: [{ original: 'Phở gà', translation: 'Chicken pho', romanized: '', box: { x: 0.1, y: 0.1, w: 0.1, h: 0.06 } }],
  });
  await render(<CameraTranslate mine="en" bottom={0} />);
  await fireEvent.press(screen.getByRole('button', { name: 'Choose from photos' }));
  await fireEvent.press(screen.getByRole('button', { name: 'Translate selection' }));
  expect(await screen.findAllByText('Chicken pho')).toHaveLength(1);
  expect(screen.queryByText('Original')).toBeNull();
  expect(screen.queryByText('Show translation')).toBeNull();
  expect(screen.queryByText('Phở gà')).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: 'Show original text' }));
  expect(screen.getByText('Phở gà')).toBeTruthy();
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
  await press('Translate selection');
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
    .mockResolvedValueOnce({ detected: 'vi', gist: 'निकास', lines: [{ original: '出口', translation: 'Way out', romanized: '', box: { x: 0, y: 0, w: 1, h: 0.1 } }] });
  await render(<CameraTranslate mine="en" bottom={0} />);
  const press = (name: string) => fireEvent.press(screen.getByRole('button', { name }));
  await press('Choose from photos');
  await press('Translate selection');
  await screen.findByText('Reading the text…');
  await press('To · English');
  await press('hi');
  await screen.findByText('निकास');
  await act(async () => { finish({ detected: 'vi', gist: 'Exit', lines: [{ original: '出口', translation: 'Way out', romanized: '', box: { x: 0, y: 0, w: 1, h: 0.1 } }] }); });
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
  await fireEvent.press(screen.getByRole('button', { name: 'Translate selection' }));
  expect(await screen.findByRole('button', { name: 'From · Odia (detected)' })).toBeTruthy();
  expect(screen.getByText('Odisha')).toBeTruthy();
  expect(screen.getByText('AI explanation')).toBeTruthy();
  expect(screen.getByText('The passage introduces Odisha.')).toBeTruthy();
});

test.each(['Take a photo', 'Choose from photos'])('crop before upload with %s', async (action) => {
  jest.mocked(translateSign).mockClear();
  await render(<CameraTranslate mine="en" bottom={0} />);
  const press = (name: string) => fireEvent.press(screen.getByRole('button', { name }));
  await press(action);
  await screen.findByText('Crop photo');
  expect(translateSign).not.toHaveBeenCalled();
  await fireEvent(screen.getByRole('adjustable', { name: 'Top left corner' }), 'accessibilityAction', { nativeEvent: { actionName: 'decrement' } });
  await press('Translate selection');
  await screen.findByText('Exit');
  expect(translateSign).toHaveBeenCalledWith('CROP', 'image/jpeg', 'en', undefined, expect.any(AbortSignal));
});

test('reuse only the same photo and direction, including after cancelling crop', async () => {
  jest.mocked(translateSign).mockClear();
  await render(<CameraTranslate mine="en" bottom={0} />);
  const press = (name: string) => fireEvent.press(screen.getByRole('button', { name }));
  await press('Choose from photos');
  await press('Translate selection');
  await screen.findByText('Exit');
  await press('To · English');
  await press('hi');
  await screen.findByText('Exit');
  await press('To · Hindi');
  await press('en');
  await screen.findByText('Exit');
  expect(translateSign).toHaveBeenCalledTimes(2);
  await press('Crop');
  await press('Cancel');
  expect(screen.getByText('Exit')).toBeTruthy();
  await press('Crop');
  await press('Translate selection');
  await screen.findByText('Exit');
  expect(translateSign).toHaveBeenCalledTimes(3);
  await press('Photos');
  await press('Translate selection');
  await screen.findByText('Exit');
  expect(translateSign).toHaveBeenCalledTimes(4);
});

test('switching source or evicting an old direction needs a fresh translation', async () => {
  jest.mocked(translateSign).mockClear();
  await render(<CameraTranslate mine="en" bottom={0} />);
  const press = (name: string) => fireEvent.press(screen.getByRole('button', { name }));
  await press('Choose from photos');
  await press('Translate selection');
  await screen.findByText('Exit');
  await press('From · Japanese (detected)');
  await press('vi');
  await screen.findByText('Exit');
  expect(translateSign).toHaveBeenCalledTimes(2);
  for (const [label, next] of [['English', 'hi'], ['Hindi', 'or'], ['Odia', 'vi'], ['Vietnamese', 'en']]) {
    await press('To · ' + label);
    await press(next);
    await screen.findByText('Exit');
  }
  expect(translateSign).toHaveBeenCalledTimes(6);
});

test('cancel before upload leaves the photo private', async () => {
  jest.mocked(translateSign).mockClear();
  await render(<CameraTranslate mine="en" bottom={0} />);
  const press = (name: string) => fireEvent.press(screen.getByRole('button', { name }));
  await press('Choose from photos');
  await screen.findByText('Crop photo');
  await press('Cancel');
  expect(screen.getByText('Choose from photos')).toBeTruthy();
  expect(translateSign).not.toHaveBeenCalled();
});

test('read the passage together and never reuse uncertain recognition', async () => {
  const box = { x: 0, y: 0, w: 1, h: 0.1 };
  jest.mocked(translateSign).mockClear().mockResolvedValueOnce({
    detected: 'or', gist: 'A story', reviewRequired: true,
    lines: [
      { original: 'ଜଣେ', translation: 'An old man', romanized: '', box },
      { original: 'ବୃଦ୍ଧ', translation: 'lived here.', romanized: '', box },
    ],
  });
  await render(<CameraTranslate mine="en" bottom={0} />);
  const press = (name: string) => fireEvent.press(screen.getByRole('button', { name }));
  await press('Choose from photos');
  await press('Translate selection');
  expect(await screen.findByText('An old man lived here.')).toBeTruthy();
  expect(screen.queryByText('An old man')).toBeNull();
  await press('To · English');
  await press('hi');
  await press('To · Hindi');
  await press('en');
  expect(translateSign).toHaveBeenCalledTimes(3);
});

test('retry refreshes a cached result and reopening crop retains the selection', async () => {
  const translate = jest.mocked(translateSign).mockClear();
  const press = (name: string) => fireEvent.press(screen.getByRole('button', { name }));
  await render(<CameraTranslate mine="en" bottom={0} />);
  await press('From · Detect language');
  await press('or');
  await press('Choose from photos');
  await fireEvent(screen.getByRole('adjustable', { name: 'Top left corner' }), 'accessibilityAction', { nativeEvent: { actionName: 'decrement' } });
  await press('Translate selection');
  await screen.findByText('Exit');
  await press('Retry');
  await screen.findByText('Exit');
  expect(translate).toHaveBeenCalledTimes(2);
  await press('Crop');
  await press('Translate selection');
  await screen.findByText('Exit');
  expect(translate).toHaveBeenCalledTimes(3);
  expect(translate).toHaveBeenLastCalledWith('CROP', 'image/jpeg', 'en', 'or', expect.any(AbortSignal));
});

test('a transient failure retries only once and manual retry uses the same image', async () => {
  const temporary = Object.assign(new ApiError('Unavailable'), { retryable: true });
  const translate = jest.mocked(translateSign).mockClear()
    .mockRejectedValueOnce(temporary).mockRejectedValueOnce(temporary);
  const press = (name: string) => fireEvent.press(screen.getByRole('button', { name }));
  await render(<CameraTranslate mine="en" bottom={0} />);
  await press('Choose from photos');
  await press('Translate selection');
  expect(await screen.findByText('Retrying translation…')).toBeTruthy();
  await screen.findByText('Try again');
  expect(translate).toHaveBeenCalledTimes(2);
  await press('Try again');
  await screen.findByText('Exit');
  expect(translate).toHaveBeenCalledTimes(3);
  expect(translate).toHaveBeenLastCalledWith('/9j/JPEG', 'image/jpeg', 'en', undefined, expect.any(AbortSignal));
});

test('language change cancels a pending retry and unreadable text never auto retries', async () => {
  jest.useFakeTimers();
  try {
    const translate = jest.mocked(translateSign).mockClear()
      .mockRejectedValueOnce(Object.assign(new ApiError('Timeout'), { retryable: true }))
      .mockRejectedValueOnce(Object.assign(new ApiError('No text'), { retryable: false }));
    const press = (name: string) => fireEvent.press(screen.getByRole('button', { name }));
    await render(<CameraTranslate mine="en" bottom={0} />);
    await press('Take a photo');
    await press('Translate selection');
    expect(screen.getByText('Retrying translation…')).toBeTruthy();
    await press('To · English');
    await press('hi');
    await act(async () => { await jest.advanceTimersByTimeAsync(2000); });
    expect(translate).toHaveBeenCalledTimes(2);
    expect(screen.getByText('Try again')).toBeTruthy();
  } finally { jest.useRealTimers(); }
});

test('a failed review never presents a toolbar as a translation or caches the result', async () => {
  const box = { x: 0, y: 0, w: 1, h: 0.1 };
  const translate = jest.mocked(translateSign).mockClear().mockResolvedValueOnce({
    detected: 'en', gist: 'This is unreadable text with jumbled characters.',
    lines: [{ original: 'Discussion Read E AQA DHEA 6098', translation: 'Discussion Read E', romanized: '', box }],
  });
  await render(<CameraTranslate mine="en" bottom={0} />);
  const press = (name: string) => fireEvent.press(screen.getByRole('button', { name }));
  await press('Choose from photos');
  await press('Translate selection');
  expect(await screen.findByText('Try again')).toBeTruthy();
  expect(screen.queryByText('From · English (detected)')).toBeNull();
  expect(screen.queryByText('Discussion Read E')).toBeNull();
  expect(screen.queryByText('AI explanation')).toBeNull();
  await press('To · English');
  await press('hi');
  await press('To · Hindi');
  await press('en');
  expect(translate).toHaveBeenCalledTimes(3);
});

test('Hindi camera translation reads the entire Odia passage and explanation with the studio voice', async () => {
  jest.mocked(translateSign).mockResolvedValueOnce({
    detected: 'hi', gist: 'କାଗଜ ଡଙ୍ଗାର କାହାଣୀ',
    lines: ['ବର୍ଷା ଛାଡ଼ିଲା।', 'ମୀନା ଡଙ୍ଗା ତିଆରି କଲା।'].map((translation, i) => ({
      original: ['बारिश थमी।', 'मीना ने नाव बनाई।'][i], translation, romanized: '',
      box: { x: 0, y: i * 0.2, w: 1, h: 0.2 },
    })),
  });
  await render(<CameraTranslate mine="or" bottom={0} />);
  await fireEvent.press(screen.getByRole('button', { name: 'Choose from photos' }));
  await fireEvent.press(screen.getByRole('button', { name: 'Translate selection' }));
  const readers = await screen.findAllByTestId('reader');
  expect(screen.getByText('ବର୍ଷା ଛାଡ଼ିଲା। ମୀନା ଡଙ୍ଗା ତିଆରି କଲା।')).toBeTruthy();
  expect(readers.map(reader => JSON.parse(reader.props.accessibilityLabel))).toEqual([
    { text: 'ବର୍ଷା ଛାଡ଼ିଲା।\nମୀନା ଡଙ୍ଗା ତିଆରି କଲା।', lang: 'or', studioVoice: true },
    { text: 'କାଗଜ ଡଙ୍ଗାର କାହାଣୀ', lang: 'or', studioVoice: true },
  ]);
});

test('camera speech joins visual line wraps and keeps prices, initials and quoted sentences intact', async () => {
  jest.mocked(translateSign).mockResolvedValueOnce({
    detected: 'hi', gist: '“Ready?” She asked.',
    lines: [{ original: 'किराया', translation: 'Dr. Rai paid\n12.50. Then he left.', romanized: '', box: { x: 0, y: 0, w: 1, h: 0.2 } }],
  });
  await render(<CameraTranslate mine="en" bottom={0} />);
  await fireEvent.press(screen.getByRole('button', { name: 'Choose from photos' }));
  await fireEvent.press(screen.getByRole('button', { name: 'Translate selection' }));
  const readers = await screen.findAllByTestId('reader');
  expect(readers.map(reader => JSON.parse(reader.props.accessibilityLabel).text)).toEqual([
    'Dr. Rai paid 12.50.\nThen he left.', '“Ready?”\nShe asked.',
  ]);
});
