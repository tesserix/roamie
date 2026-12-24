import { type ReactNode, useEffect, useState } from 'react';
import { ScrollView } from 'react-native';
import { AccountDeletion } from '@/components/account-deletion';
import { Text } from '@/components/typography';
import { Button, Screen } from '@/components/ui';
import { font, space, useColors } from '@/constants/theme';
import { deletionDate } from '@/lib/deletion-date';
import { signOut } from '@/lib/sign-out';
import { apiRequest } from '@/lib/trip-api';

/** Replaces the app with a restore screen while the account is waiting to be deleted. */
export function DeletionGate({ children }: { children: ReactNode }) {
  const c = useColors();
  const [eraseAfter, setEraseAfter] = useState<string | null>(null), [busy, setBusy] = useState(false), [error, setError] = useState('');

  // Offline or failed checks leave the app usable; the API still refuses a locked account.
  useEffect(() => {
    let live = true;
    apiRequest<{ eraseAfter?: string | null }>('/v1/auth/account', undefined, res => res.json(), 12000, undefined, 'GET')
      .then(result => { if (live) setEraseAfter(result?.eraseAfter ?? null); })
      .catch(() => {});
    return () => { live = false; };
  }, []);

  async function restore() {
    setBusy(true); setError('');
    try {
      await apiRequest('/v1/auth/account/restore', {}, res => res.json(), 15000, undefined, 'POST');
      setEraseAfter(null);
    } catch (problem) { setError(problem instanceof Error ? problem.message : 'Could not restore your account. Please retry.'); }
    finally { setBusy(false); }
  }

  if (!eraseAfter) return <>{children}</>;
  return <Screen title="Account scheduled for deletion">
    <ScrollView contentContainerStyle={{ padding: space.md, gap: space.md }}>
      <Text style={[font.body, { color: c.text }]}>Your account will be permanently deleted on {deletionDate(eraseAfter)}. Restore it to keep your trips, preferences and postcards.</Text>
      <Button label="Restore my account" busy={busy} onPress={() => { void restore(); }} />
      {error ? <Text accessibilityRole="alert" style={[font.body, { color: c.danger }]}>{error}</Text> : null}
      <Button label="Sign out" kind="secondary" onPress={() => { void signOut(); }} />
      <AccountDeletion scheduled />
    </ScrollView>
  </Screen>;
}
