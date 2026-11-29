import { z } from 'zod';
import { HttpUrlSchema, StorageKeySchema } from './common.js';
import { UpdateEventSchema } from './events.js';

/** `POST /v1/events/import`: a venue, ticketing or festival page to read an event from. */
export const ImportEventRequestSchema = z.object({ url: HttpUrlSchema });
export type ImportEventRequest = z.infer<typeof ImportEventRequestSchema>;

/** Max lineup names returned (matches the lineup screen's limit). */
export const IMPORT_LINEUP_MAX = 50;
export const IMPORT_ARTIST_NAME_MAX = 100;

/**
 * A pre-filled, unsaved event draft. Every event field is optional and, when present, already
 * passes the same rules as `CreateEventInput`, so the form can use it as is. Nothing is saved
 * until the organizer submits the normal create form (which still goes through admin review).
 */
export const EventImportDraftSchema = UpdateEventSchema.pick({
  title: true,
  description: true,
  venueName: true,
  address: true,
  city: true,
  country: true,
  startsAt: true,
  endsAt: true,
}).extend({
  /** The poster, copied into MUSO's public bucket. Usable directly as `coverKey` on create. */
  coverKey: StorageKeySchema.nullable(),
  /** Public URL of `coverKey`, for the form's preview. */
  coverUrl: z.string().nullable(),
  /** Artist names found on the page. Artists are still added on the lineup screen. */
  lineup: z.array(z.string().min(1).max(IMPORT_ARTIST_NAME_MAX)).max(IMPORT_LINEUP_MAX),
  /** Poster image on the source site (absolute http(s) URL). */
  posterUrl: z.string().nullable(),
  sourceUrl: z.string(),
  /** Things the organizer should double-check, e.g. times without a time zone. */
  warnings: z.array(z.string()),
});
export type EventImportDraft = z.infer<typeof EventImportDraftSchema>;
