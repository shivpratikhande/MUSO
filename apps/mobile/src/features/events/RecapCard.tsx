import { ApiError } from '@muso/api-client';
import type { EventRecap } from '@muso/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { setAudioModeAsync, useAudioPlayer, useAudioPlayerStatus } from 'expo-audio';
import { Share, View } from 'react-native';
import { AppText, Button, Card, FormError, LoadingState } from '@/components/ui';
import { api, errorMessage } from '@/services/api';
import { useTheme } from '@/theme';

export const recapKey = (eventId: string) => ['events', eventId, 'recap'] as const;

const isCode = (err: unknown, code: string) => err instanceof ApiError && err.code === code;

const clock = (s: number) => {
  const total = Math.max(0, Math.floor(s));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
};

/**
 * "Play recap": a 30–60 second spoken summary of the event (lineup, clips, most-watched
 * creators, reward pool, tips), voiced by ElevenLabs from MUSO's own data. The script is shown
 * as a transcript for accessibility. Organizers (and admins) can regenerate it.
 */
export function RecapCard({
  eventId,
  eventTitle,
  canManage,
}: {
  eventId: string;
  eventTitle: string;
  canManage: boolean;
}) {
  const t = useTheme();
  const qc = useQueryClient();
  const recap = useQuery({
    queryKey: recapKey(eventId),
    queryFn: () => api.events.recap(eventId),
    // Config and "not yet" answers won't change on a retry; ElevenLabs hiccups might.
    retry: (n, err) => n < 1 && !isCode(err, 'NOT_CONFIGURED') && !isCode(err, 'CONFLICT'),
    staleTime: 5 * 60_000,
  });
  const regenerate = useMutation({
    mutationFn: () => api.events.generateRecap(eventId),
    onSuccess: (r) => qc.setQueryData(recapKey(eventId), r),
  });

  const notConfigured = isCode(recap.error, 'NOT_CONFIGURED');

  return (
    <Card>
      <AppText variant="label" tone="muted">
        Event recap
      </AppText>

      {recap.isPending ? (
        <LoadingState label="Preparing the recap…" />
      ) : notConfigured ? (
        <AppText variant="caption" tone="muted">
          Audio recaps aren’t set up on this server yet.
        </AppText>
      ) : recap.isError ? (
        <View accessibilityRole="alert" style={{ gap: t.space.sm }}>
          <AppText variant="caption" tone="muted">
            {errorMessage(recap.error)}
          </AppText>
          <Button
            label="Try again"
            variant="ghost"
            fullWidth={false}
            onPress={() => void recap.refetch()}
          />
        </View>
      ) : (
        <RecapPlayer recap={recap.data} eventTitle={eventTitle} />
      )}

      {canManage && !notConfigured ? (
        <>
          <Button
            label={recap.data ? 'Refresh recap' : 'Generate recap'}
            variant="ghost"
            loading={regenerate.isPending}
            onPress={() => regenerate.mutate()}
            accessibilityHint="Writes a new recap from the latest data and voices it again"
          />
          <FormError message={regenerate.isError ? errorMessage(regenerate.error) : null} />
        </>
      ) : null}
    </Card>
  );
}

function RecapPlayer({ recap, eventTitle }: { recap: EventRecap; eventTitle: string }) {
  const t = useTheme();
  // A new URL (after a refresh) gives a new player.
  const player = useAudioPlayer({ uri: recap.audioUrl });
  const status = useAudioPlayerStatus(player);
  const atEnd = status.duration > 0 && status.currentTime >= status.duration - 0.25;

  const toggle = async () => {
    if (status.playing) {
      player.pause();
      return;
    }
    // Play even when the iPhone's silent switch is on.
    await setAudioModeAsync({ playsInSilentMode: true }).catch(() => undefined);
    if (atEnd || status.didJustFinish) await player.seekTo(0);
    player.play();
  };

  const generated = new Date(recap.generatedAt).toLocaleString(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  });

  return (
    <View style={{ gap: t.space.md }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: t.space.md }}>
        <View style={{ flex: 1 }}>
          <Button
            label={status.playing ? '❚❚ Pause' : atEnd ? '↺ Play again' : '▶ Play recap'}
            onPress={() => void toggle()}
            accessibilityLabel={status.playing ? 'Pause recap' : 'Play recap'}
          />
        </View>
        <AppText variant="caption" tone="muted" accessibilityLabel="Playback position">
          {clock(status.currentTime)}
          {status.duration > 0 ? ` / ${clock(status.duration)}` : ''}
        </AppText>
      </View>

      {recap.status === 'STALE' ? (
        <AppText variant="caption" tone="muted">
          There’s been new activity since this recap was made. It refreshes automatically.
        </AppText>
      ) : null}

      <View style={{ gap: t.space.xs }}>
        <AppText variant="label" tone="muted">
          Transcript
        </AppText>
        <AppText selectable>{recap.script}</AppText>
        <AppText variant="caption" tone="muted">
          Voiced by ElevenLabs · {generated}
        </AppText>
      </View>

      <Button
        label="Share recap"
        variant="secondary"
        onPress={() =>
          void Share.share({
            message: `${eventTitle}: the MUSO recap 🎧 ${recap.audioUrl}`,
            url: recap.audioUrl,
          }).catch(() => undefined)
        }
      />
    </View>
  );
}
