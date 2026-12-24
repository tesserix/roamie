import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Linking, View } from 'react-native';
import { Text } from '@/components/typography';
import { font, useColors } from '@/constants/theme';
import { useReminders } from '@/lib/reminder-provider';
import { checkTripReadiness, type DestinationCheck } from '@/lib/trip-readiness';
import type { Trip } from '@/lib/trips';
import { Button, Card } from './ui';

export function TripReadiness({ trip }: { trip: Trip }) {
  const c = useColors(),
    reminders = useReminders();
  const [checks, setChecks] = useState<DestinationCheck[]>([]);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const task = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      task.current?.abort();
      task.current = null;
    },
    [],
  );
  async function check() {
    if (task.current) return;
    const controller = new AbortController();
    task.current = controller;
    setBusy(true);
    setError('');
    setChecks([]);
    try {
      const result = await checkTripReadiness(trip, controller.signal);
      if (!controller.signal.aborted) {
        setChecks(result);
        await reminders?.rememberWeather(trip, result);
      }
    } catch (e) {
      if (!controller.signal.aborted)
        setError(e instanceof Error ? e.message : 'Trip checks are unavailable.');
    } finally {
      if (task.current === controller) {
        task.current = null;
        setBusy(false);
      }
    }
  }
  return (
    <Card>
      <Text accessibilityRole="header" style={[font.headline, { color: c.text }]}>
        Before you go
      </Text>
      <Text style={[font.body, { color: c.muted }]}>
        Review each stop’s forecast and entry requirements. Weather checks use approximate destination
        coordinates.
      </Text>
      {busy ? (
        <View style={{ gap: 12 }}>
          <ActivityIndicator accessibilityLabel="Checking trip conditions" color={c.accent} />
          <Text accessibilityLiveRegion="polite" style={[font.body, { color: c.text }]}>
            Checking your destinations…
          </Text>
          <Button
            label="Cancel trip check"
            kind="secondary"
            onPress={() => {
              task.current?.abort();
              task.current = null;
              setBusy(false);
            }}
          />
        </View>
      ) : (
        <Button
          label={checks.length ? 'Refresh trip checks' : 'Check weather & entry guidance'}
          kind="secondary"
          onPress={() => void check()}
        />
      )}
      {!!error && (
        <Text accessibilityRole="alert" style={[font.body, { color: c.danger }]}>
          {error}
        </Text>
      )}
      {checks.map((check, i) => (
        <View key={i} style={{ gap: 14, paddingTop: 16, borderTopWidth: 1, borderColor: c.border }}>
          <Text accessibilityRole="header" style={[font.headline, { color: c.text }]}>
            {check.destination}
          </Text>
          <Text style={[font.caption, { color: c.muted }]}>
            {check.start} – {check.end}
          </Text>
          {!check.error && check.weather?.response.status !== 'ok' && (
            <Text style={[font.body, { color: c.muted }]}>
              Weather has not been verified for this destination.
            </Text>
          )}
          {!!check.error && <Text style={[font.body, { color: c.danger }]}>{check.error}</Text>}
          {[check.weather, check.entry]
            .flatMap((response) => response?.response.recommendations ?? [])
            .map((fact, index, all) => (
              <View key={fact.id} style={{ gap: 10 }}>
                <Text style={[font.headline, { color: c.text }]}>{fact.name}</Text>
                {fact.weather?.local_date && (
                  <Text style={[font.body, { color: c.text }]}>
                    {fact.weather.minimum_celsius ?? '—'}° – {fact.weather.maximum_celsius ?? '—'}°C
                    {fact.weather.precipitation_percent != null
                      ? ` · Precipitation chance ${fact.weather.precipitation_percent}%`
                      : ''}
                  </Text>
                )}
                {!!fact.weather?.missing_dates.length && (
                  <Text style={[font.body, { color: c.muted }]}>
                    Forecast unavailable for {fact.weather.missing_dates.length} trip day(s). See the provider
                    guidance below.
                  </Text>
                )}
                {[...(fact.weather?.suggestions ?? []), ...(fact.entry?.checklist ?? [])].map(
                  (item, index) => (
                    <Text key={index} style={[font.body, { color: c.text }]}>
                      {item}
                    </Text>
                  ),
                )}
                {!!fact.entry && (
                  <Text style={[font.caption, { color: c.muted }]}>
                    Visa eligibility and fees are unverified. Passport country, residency, purpose and transit
                    stops affect the requirements.
                  </Text>
                )}
                {fact.weather && !all.slice(0, index).some((item) => item.source_url === fact.source_url) && (
                  <Text style={[font.caption, { color: c.muted }]}>
                    Updated {new Date(fact.observed_at).toLocaleString()}
                  </Text>
                )}
                {!all.slice(0, index).some((item) => item.source_url === fact.source_url) && (
                  <Button
                    label={fact.weather ? weatherSourceLabel(fact.source_url) : 'Open entry guidance source'}
                    kind="secondary"
                    onPress={() => {
                      if (fact.source_url.startsWith('https://'))
                        void Linking.openURL(fact.source_url).catch(() =>
                          setError('Could not open the source. Please try again.'),
                        );
                    }}
                  />
                )}
              </View>
            ))}
        </View>
      ))}
    </Card>
  );
}

function weatherSourceLabel(source: string): string {
  try {
    const host = new URL(source).hostname;
    if (host === 'open-meteo.com') return 'Weather by Open-Meteo · Source';
    if (host === 'api.met.no' || host === 'www.met.no') return 'Weather by MET Norway · Source';
    if (host === 'developers.google.com') return 'Weather by Google · Source';
  } catch {
    /* Invalid sources have no provider attribution. */
  }
  return 'Weather source';
}
