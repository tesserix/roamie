import { beforeEach, expect, jest, test } from '@jest/globals';
import { Text } from 'react-native';
import { render, screen, fireEvent, waitFor } from '@testing-library/react-native';
import { DeletionGate } from '../../components/deletion-gate';
import { apiRequest } from '../trip-api';

jest.mock('react-native-safe-area-context', () => ({useSafeAreaInsets:()=>({top:0,bottom:0,left:0,right:0})}));
jest.mock('../trip-api', () => ({apiRequest:jest.fn()}));
jest.mock('../store', () => ({useStore:()=>({clearAll:jest.fn()})}));
jest.mock('../apple-revocation', () => ({appleDeletionCode:jest.fn()}));
const mockSignOut = jest.fn(async () => {});
jest.mock('../sign-out', () => ({signOut:()=>mockSignOut()}));

const request = jest.mocked(apiRequest);
const app = <DeletionGate><Text>Your trips</Text></DeletionGate>;
beforeEach(() => { request.mockReset(); mockSignOut.mockClear(); });

test('an account that is not scheduled, or cannot be checked, opens normally', async () => {
 request.mockRejectedValue(new Error('offline'));
 await render(app);
 await waitFor(()=>expect(request).toHaveBeenCalled());
 expect(screen.getByText('Your trips')).toBeTruthy();
});
test('a scheduled account shows its date and can be restored', async () => {
 request.mockResolvedValueOnce({eraseAfter:'2027-01-24T10:00:00Z'}).mockResolvedValueOnce({restored:true});
 await render(app);
 await waitFor(()=>expect(screen.getByText(/January 2027/)).toBeTruthy());
 expect(screen.queryByText('Your trips')).toBeNull();
 await fireEvent.press(screen.getByRole('button',{name:'Restore my account'}));
 await waitFor(()=>expect(screen.getByText('Your trips')).toBeTruthy());
 expect(request).toHaveBeenLastCalledWith('/v1/auth/account/restore', {}, expect.any(Function), expect.any(Number), undefined, 'POST');
});
test('a failed restore says so and signing out stays available', async () => {
 request.mockResolvedValueOnce({eraseAfter:'2027-01-24T10:00:00Z'}).mockRejectedValueOnce(new Error('offline'));
 await render(app);
 await waitFor(()=>expect(screen.getByRole('button',{name:'Restore my account'})).toBeTruthy());
 await fireEvent.press(screen.getByRole('button',{name:'Restore my account'}));
 await waitFor(()=>expect(screen.getByRole('alert').props.children).toContain('offline'));
 await fireEvent.press(screen.getByRole('button',{name:'Sign out'}));
 expect(mockSignOut).toHaveBeenCalled();
});
