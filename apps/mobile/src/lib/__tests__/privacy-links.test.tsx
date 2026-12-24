import { expect, jest, test, beforeEach } from '@jest/globals';
import { Alert, Linking } from 'react-native';
import { render, screen, fireEvent, waitFor } from '@testing-library/react-native';
import { PrivacyLinks } from '../../components/privacy-links';
import { fetch } from 'expo/fetch';

jest.mock('@react-native-async-storage/async-storage', () => ({getItem:jest.fn(async()=>null),setItem:jest.fn(async()=>{})}));
jest.mock('expo/fetch', () => ({fetch:jest.fn()}));
jest.mock('../auth-client', () => ({API_BASE:'https://roamie-api.tesserix.app',session:{current:()=>({sub:'alice'}),revision:()=>1,accessToken:async()=>'token'}}));

const mockClearAll = jest.fn(async () => {}), mockSignOut = jest.fn(async () => {});
jest.mock('../store', () => ({useStore:()=>({clearAll:mockClearAll})}));
jest.mock('../sign-out', () => ({signOut:()=>mockSignOut()}));

const mockAppleCode = jest.fn(async (): Promise<string | undefined> => undefined);
jest.mock('../apple-revocation', () => ({appleDeletionCode:()=>mockAppleCode()}));

beforeEach(() => { mockClearAll.mockClear(); mockSignOut.mockClear();  jest.restoreAllMocks(); jest.mocked(fetch).mockReset(); });
const deleted = () => ({ok:true,status:200,json:async()=>({deleted:true})}) as Awaited<ReturnType<typeof fetch>>;
async function confirmDeletion() {
 await fireEvent.press(screen.getByRole('button',{name:'Delete my account'}));
 await fireEvent.press(screen.getByRole('button',{name:'Delete permanently'}));
}
test('the account is deleted in the app only after confirmation', async () => {
 jest.mocked(fetch).mockResolvedValue(deleted());
 await render(<PrivacyLinks />);
 await fireEvent.press(screen.getByRole('button', {name:'Delete my account'}));
 expect(fetch).not.toHaveBeenCalled();
 await fireEvent.press(screen.getByRole('button', {name:'Delete permanently'}));
 await waitFor(()=>expect(mockSignOut).toHaveBeenCalled());
 expect(mockClearAll).toHaveBeenCalled();
 expect(fetch).toHaveBeenCalledWith('https://roamie-api.tesserix.app/v1/auth/account',expect.objectContaining({method:'DELETE',headers:expect.objectContaining({Authorization:'Bearer token'})}));
});
test('an Apple code is sent and an unrevoked sign-in is explained', async () => {
 const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
 mockAppleCode.mockResolvedValueOnce('one-time');
 jest.mocked(fetch).mockResolvedValue({ok:true,status:200,json:async()=>({deleted:true,appleRevoked:false})} as Awaited<ReturnType<typeof fetch>>);
 await render(<PrivacyLinks />);
 await confirmDeletion();
 await waitFor(()=>expect(mockSignOut).toHaveBeenCalled());
 expect(fetch).toHaveBeenCalledWith(expect.any(String),expect.objectContaining({body:JSON.stringify({appleAuthorizationCode:'one-time'})}));
 expect(alert).toHaveBeenCalledWith('Account deleted',expect.stringContaining('Sign in with Apple'));
});
test('a failed link gives a usable support fallback without claiming a deletion happened', async () => {
 jest.spyOn(Linking, 'openURL').mockRejectedValue(new Error('unavailable'));
 await render(<PrivacyLinks />);
 await fireEvent.press(screen.getByRole('link', {name:'Privacy policy'}));
 await waitFor(() => expect(screen.getByRole('alert').props.children).toContain('sales@tesserix.app'));
 expect(screen.queryByText('Account deleted')).toBeNull();
});
test('a failed deletion stays retryable and keeps this phone signed in', async () => {
 jest.mocked(fetch).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(deleted());
 await render(<PrivacyLinks />);
 await confirmDeletion();
 await waitFor(()=>expect(screen.getByRole('alert').props.children).toContain('offline'));
 expect(mockClearAll).not.toHaveBeenCalled();
 expect(mockSignOut).not.toHaveBeenCalled();
 await fireEvent.press(screen.getByRole('button',{name:'Delete permanently'}));
 await waitFor(()=>expect(mockSignOut).toHaveBeenCalled());
});
test('keeping an account cancels the confirmation without a request', async () => {
 await render(<PrivacyLinks />);
 await fireEvent.press(screen.getByRole('button',{name:'Delete my account'}));
 await fireEvent.press(screen.getByRole('button',{name:'Keep my account'}));
 expect(screen.queryByText('Delete your Roamie account?')).toBeNull();
 expect(fetch).not.toHaveBeenCalled();
});
