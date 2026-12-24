import { expect, jest, test } from '@jest/globals';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { Linking } from 'react-native';
import Sos from '../../app/sos';
import { trackEvent } from '../analytics';

jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) }));
jest.mock('../analytics', () => ({ trackEvent: jest.fn() }));
jest.mock('../location', () => ({ useHere: () => ({ status: 'ready', country: 'JP', refresh: () => {} }) }));

test('an emergency call is counted without the number, service or country', async () => {
  const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(true);
  await render(<Sos />);
  await fireEvent.press(screen.getByRole('button', { name: /^Call Police/ }));
  expect(open).toHaveBeenCalled();
  expect(jest.mocked(trackEvent).mock.calls).toEqual([['sos_call_started']]);
});
