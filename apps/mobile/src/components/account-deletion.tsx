import { useState } from 'react';
import { Alert, Pressable, View } from 'react-native';
import { Text } from '@/components/typography';
import { font, useColors } from '@/constants/theme';
import { appleDeletionCode } from '@/lib/apple-revocation';
import { signOut } from '@/lib/sign-out';
import { useStore } from '@/lib/store';
import { apiRequest } from '@/lib/trip-api';

export function AccountDeletion() {
  const c = useColors(), { clearAll } = useStore();
  const [confirm, setConfirm] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState('');
  async function erase() {
    setBusy(true); setError('');
    try {
      const appleAuthorizationCode = await appleDeletionCode();
      const result = await apiRequest<{ deleted?: boolean; appleRevoked?: boolean }>('/v1/auth/account', { appleAuthorizationCode }, res => res.json(), 30000, undefined, 'DELETE');
      if (!result.deleted) throw new Error('Could not confirm deletion. Please retry.');
      await clearAll();
      const apple = result.appleRevoked === false ? ' To end Sign in with Apple too, remove Roamie in Settings → your name → Sign in with Apple.' : '';
      Alert.alert('Account deleted', `Your Roamie account and data have been deleted.${apple}`);
      await signOut();
    } catch (problem) { setError(problem instanceof Error ? problem.message : 'Could not delete your account. Please retry.'); }
    finally { setBusy(false); }
  }
  const button = (label: string, action: () => void, danger = false) => <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled: busy, busy }} disabled={busy} onPress={action} style={({ pressed }) => ({ minHeight: 48, justifyContent: 'center', opacity: pressed || busy ? 0.6 : 1 })}>
    <Text style={[font.body, { color: danger ? c.danger : c.accent }]}>{label}</Text>
  </Pressable>;
  return <View style={{ gap: 8 }}>
    {confirm ? <>
      <Text accessibilityRole="header" style={[font.headline, { color: c.text }]}>Delete your Roamie account?</Text>
      <Text style={[font.body, { color: c.text }]}>This deletes your account, trips, preferences and postcards now. It cannot be undone.</Text>
      <Text style={[font.body, { color: c.muted }]}>In shared trips, others keep the expenses and you appear as “Former traveller”. Backup copies expire on their normal schedule. Files you exported or shared stay where they are.</Text>
      {button(busy ? 'Deleting…' : 'Delete permanently', () => { void erase(); }, true)}
      {button('Keep my account', () => { setConfirm(false); setError(''); })}
    </> : button('Delete my account', () => setConfirm(true), true)}
    {error ? <Text accessibilityRole="alert" style={[font.body, { color: c.danger }]}>{error}</Text> : null}
  </View>;
}
