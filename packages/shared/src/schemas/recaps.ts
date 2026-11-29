import { z } from 'zod';

/**
 * Event audio recap: a 30–60 second spoken summary of an event, written from MUSO's own data
 * (lineup, clips, most-watched creators, reward pool, tips) and voiced by ElevenLabs.
 *
 * - READY: the audio matches the event's current data.
 * - STALE: the data has moved on since this audio was made (a refresh is throttled or failed),
 *   so the older recap is served until the next one is generated.
 */
export const RECAP_STATUSES = ['READY', 'STALE'] as const;
export type RecapStatus = (typeof RECAP_STATUSES)[number];

export const EventRecapSchema = z.object({
  status: z.enum(RECAP_STATUSES),
  /** Public mp3 URL (public bucket). */
  audioUrl: z.url(),
  /** What the voice says: shown as a transcript under the player. */
  script: z.string().min(1),
  generatedAt: z.iso.datetime(),
});
export type EventRecap = z.infer<typeof EventRecapSchema>;
