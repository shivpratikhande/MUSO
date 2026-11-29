import { ImportEventRequestSchema, type EventImportDraft } from '@muso/shared';
import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { View } from 'react-native';
import { AppText, Button, Card, Pill, TextField } from '@/components/ui';
import { api, errorMessage } from '@/services/api';
import { useTheme } from '@/theme';

const FIELD_NAMES: [keyof EventImportDraft, string][] = [
  ['title', 'name'],
  ['description', 'description'],
  ['venueName', 'venue'],
  ['address', 'address'],
  ['city', 'city'],
  ['country', 'country'],
  ['startsAt', 'start'],
  ['endsAt', 'end'],
  ['coverKey', 'poster'],
];

/** Accepts links pasted without a scheme ("songkick.com/…"). */
const withScheme = (v: string) => (/^[a-z][a-z0-9+.-]*:/i.test(v) ? v : `https://${v}`);

/**
 * "Import from link": reads a venue, ticketing or festival page into the form below. Nothing is
 * saved; the organizer reviews the fields and submits as usual.
 */
export function ImportFromLink({ onDraft }: { onDraft: (draft: EventImportDraft) => void }) {
  const t = useTheme();
  const [url, setUrl] = useState('');
  const [inputError, setInputError] = useState<string | undefined>();
  const importer = useMutation({
    mutationFn: api.events.importFromLink,
    onSuccess: onDraft,
  });

  const run = () => {
    const parsed = ImportEventRequestSchema.safeParse({ url: withScheme(url.trim()) });
    if (!parsed.success) {
      setInputError(parsed.error.issues[0]?.message ?? 'Enter a valid http(s) link');
      return;
    }
    setInputError(undefined);
    importer.mutate(parsed.data);
  };

  const draft = importer.data;
  const filled = draft ? FIELD_NAMES.filter(([k]) => draft[k] != null).map(([, n]) => n) : [];

  return (
    <Card>
      <AppText variant="heading">Import from link</AppText>
      <AppText variant="caption" tone="muted">
        Paste the event’s page on a venue, ticketing or festival site and we’ll fill in what we can.
        Check everything before you create the event.
      </AppText>
      <TextField
        label="Event page link"
        placeholder="https://"
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType="url"
        returnKeyType="go"
        value={url}
        onChangeText={(v) => {
          setUrl(v);
          if (inputError) setInputError(undefined);
        }}
        onSubmitEditing={run}
        editable={!importer.isPending}
        error={inputError ?? (importer.isError ? errorMessage(importer.error) : undefined)}
      />
      <Button
        label={importer.isPending ? 'Reading the page…' : 'Import from link'}
        variant="secondary"
        loading={importer.isPending}
        disabled={!url.trim()}
        onPress={run}
      />

      {draft && !importer.isPending ? (
        <View style={{ gap: t.space.sm }} accessibilityLiveRegion="polite">
          <AppText variant="caption">
            {filled.length
              ? `Filled in: ${filled.join(', ')}.`
              : 'No form fields could be filled from that page.'}
          </AppText>
          {draft.lineup.length ? (
            <View style={{ gap: t.space.xs }}>
              <AppText variant="label" tone="muted">
                Lineup found on the page
              </AppText>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: t.space.xs }}>
                {draft.lineup.map((name) => (
                  <Pill key={name} label={name} />
                ))}
              </View>
              <AppText variant="caption" tone="muted">
                Add these artists on the lineup screen after you create the event.
              </AppText>
            </View>
          ) : null}
          {draft.warnings.map((w) => (
            <AppText key={w} variant="caption" tone="danger">
              {w}
            </AppText>
          ))}
        </View>
      ) : null}
    </Card>
  );
}
