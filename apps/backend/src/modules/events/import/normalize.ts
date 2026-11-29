import {
  EventImportDraftSchema,
  HttpUrlSchema,
  IMPORT_ARTIST_NAME_MAX,
  IMPORT_LINEUP_MAX,
  UpdateEventSchema,
  type EventImportDraft,
} from '@muso/shared';
import { toCountryCode } from './countries.js';

/**
 * JSON Schema sent to Firecrawl's JSON-format extraction. Every field is nullable so the model
 * can say "not on the page" instead of inventing something. The output is still treated as
 * untrusted and goes through `normalizeExtraction`.
 */
export const EXTRACTION_SCHEMA = {
  type: 'object',
  properties: {
    title: { type: ['string', 'null'], description: 'Name of the event' },
    description: {
      type: ['string', 'null'],
      description: 'Plain-text description of the event, without ticket prices or boilerplate',
    },
    venueName: { type: ['string', 'null'], description: 'Name of the venue' },
    address: { type: ['string', 'null'], description: 'Street address of the venue' },
    city: { type: ['string', 'null'] },
    country: {
      type: ['string', 'null'],
      description: 'ISO 3166-1 alpha-2 country code if known, otherwise the country name',
    },
    startsAt: {
      type: ['string', 'null'],
      description: 'Start date and time, ISO 8601, with the UTC offset if the page gives one',
    },
    endsAt: {
      type: ['string', 'null'],
      description: 'End date and time, ISO 8601, with the UTC offset if the page gives one',
    },
    timezone: {
      type: ['string', 'null'],
      description: 'IANA time zone of the venue, e.g. Asia/Kolkata',
    },
    lineup: {
      type: 'array',
      items: { type: 'string' },
      description: 'Performing artist or band names, headliner first',
    },
    posterUrl: {
      type: ['string', 'null'],
      description: 'Absolute URL of the main event poster or cover image',
    },
  },
  required: ['title', 'lineup'],
} as const;

export const EXTRACTION_PROMPT =
  'Extract the single live music event this page is about. Use only information on the page; ' +
  'use null for anything that is not stated. Give dates as ISO 8601 and include the UTC offset ' +
  'when the page states a time zone. List performer names only (no "DJ set", times or stages).';

/** What Firecrawl returns alongside the JSON (subset we use). */
export interface ScrapeMetadata {
  title?: unknown;
  ogImage?: unknown;
  'og:image'?: unknown;
  sourceURL?: unknown;
}

export interface NormalizeInput {
  json: unknown;
  metadata?: ScrapeMetadata | null;
  sourceUrl: string;
}

type DraftFields = Omit<EventImportDraft, 'coverKey' | 'coverUrl'>;

const shape = UpdateEventSchema.shape;
const MAX_DURATION_MS = 14 * 86_400_000;

/** Collapses whitespace (keeping paragraph breaks when asked) and caps the length. */
function cleanText(v: unknown, max: number, multiline = false): string | undefined {
  if (typeof v !== 'string') return undefined;
  let s = v.replaceAll('\0', ''); // NUL bytes break Postgres text columns
  s = multiline
    ? s
        .replace(/\r\n?/g, '\n')
        .split('\n')
        .map((line) => line.replace(/[ \t\f\v]+/g, ' ').trim())
        .join('\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim()
    : s.replace(/\s+/g, ' ').trim();
  if (!s || /^(null|undefined|n\/a|none|tba|tbc|unknown)$/i.test(s)) return undefined;
  if (s.length > max) s = s.slice(0, max - 1).trimEnd() + '…';
  return s;
}

/** Keeps `value` only if the shared event schema accepts it. */
function keep<K extends keyof typeof shape>(key: K, value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const r = shape[key].safeParse(value);
  return r.success && typeof r.data === 'string' ? r.data : undefined;
}

// ───────────── Dates ─────────────

const ISO_WITH_OFFSET =
  /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:?\d{2})$/i;
const ISO_NAIVE = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?$/;
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/** Offset of `timeZone` from UTC at instant `utcMs`, in minutes. Throws on an unknown zone. */
function zoneOffsetMinutes(timeZone: string, utcMs: number): number {
  const name = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'longOffset' })
    .formatToParts(new Date(utcMs))
    .find((p) => p.type === 'timeZoneName')?.value;
  const m = /GMT([+-])(\d{2}):?(\d{2})?/.exec(name ?? '');
  if (!m) return 0; // "GMT" alone = UTC
  const mins = Number(m[2]) * 60 + Number(m[3] ?? 0);
  return m[1] === '-' ? -mins : mins;
}

function isValidZone(tz: unknown): tz is string {
  if (typeof tz !== 'string' || !tz.trim() || tz.length > 64) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

type DateResult =
  | { iso: string; zoneGuessed: boolean }
  | { iso?: undefined; reason: 'missing' | 'date-only' | 'invalid' };

/** Coerces an extracted date to ISO 8601 UTC (`…Z`, which carries an offset). */
export function coerceDate(v: unknown, timeZone?: string): DateResult {
  if (typeof v !== 'string' || !v.trim()) return { reason: 'missing' };
  const s = v.trim();
  const ok = (ms: number, zoneGuessed: boolean): DateResult => {
    if (!Number.isFinite(ms)) return { reason: 'invalid' };
    const year = new Date(ms).getUTCFullYear();
    if (year < 2000 || year > 2100) return { reason: 'invalid' };
    return { iso: new Date(ms).toISOString(), zoneGuessed };
  };

  if (ISO_WITH_OFFSET.test(s))
    return ok(Date.parse(s.replace(' ', 'T').replace(/([+-]\d{2})(\d{2})$/, '$1:$2')), false);

  const naive = ISO_NAIVE.exec(s);
  if (naive) {
    const [, y, mo, d, h, mi, se] = naive;
    const wall = Date.UTC(+y!, +mo! - 1, +d!, +h!, +mi!, +(se ?? 0));
    // Reject impossible dates like 2026-02-31 (Date.UTC would roll them over).
    const back = new Date(wall);
    if (back.getUTCMonth() !== +mo! - 1 || back.getUTCDate() !== +d! || +h! > 23 || +mi! > 59)
      return { reason: 'invalid' };
    if (isValidZone(timeZone)) {
      // Two passes so times next to a DST change land on the right offset.
      let utc = wall - zoneOffsetMinutes(timeZone, wall) * 60_000;
      utc = wall - zoneOffsetMinutes(timeZone, utc) * 60_000;
      return ok(utc, false);
    }
    return ok(wall, true); // no zone anywhere: read as UTC and ask the organizer to check
  }

  if (DATE_ONLY.test(s)) return { reason: 'date-only' };

  // RFC 2822 / other strings Date.parse understands, but only when they name a zone.
  if (/(?:\bGMT\b|\bUTC\b|[+-]\d{4}\b|Z$)/i.test(s)) return ok(Date.parse(s), false);
  return { reason: 'invalid' };
}

// ───────────── Lineup + poster ─────────────

function cleanLineup(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of v) {
    const raw =
      typeof item === 'string'
        ? item
        : item && typeof item === 'object' && typeof (item as { name?: unknown }).name === 'string'
          ? (item as { name: string }).name
          : undefined;
    const name = cleanText(raw, IMPORT_ARTIST_NAME_MAX);
    if (!name) continue;
    const k = name.toLocaleLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(name);
    if (out.length >= IMPORT_LINEUP_MAX) break;
  }
  return out;
}

/** Absolute http(s) URL (relative ones resolved against the page), or null. */
export function cleanImageUrl(v: unknown, base: string): string | null {
  const first = Array.isArray(v) ? v.find((x) => typeof x === 'string') : v;
  if (typeof first !== 'string' || !first.trim()) return null;
  try {
    const abs = new URL(first.trim(), base).toString();
    return HttpUrlSchema.safeParse(abs).success ? abs : null;
  } catch {
    return null;
  }
}

// ───────────── Main ─────────────

/**
 * Turns Firecrawl's JSON extraction into a draft the event form can use. Never throws on bad
 * input: anything that would not pass the shared event schema is dropped, not rejected.
 */
export function normalizeExtraction({ json, metadata, sourceUrl }: NormalizeInput): DraftFields {
  const src =
    json && typeof json === 'object' && !Array.isArray(json)
      ? (json as Record<string, unknown>)
      : {};
  const warnings: string[] = [];

  const title =
    keep('title', cleanText(src['title'], 100)) ?? keep('title', cleanText(metadata?.title, 100));

  const country = toCountryCode(src['country']);
  const timezone = isValidZone(src['timezone']) ? src['timezone'] : undefined;

  const start = coerceDate(src['startsAt'], timezone);
  const end = coerceDate(src['endsAt'], timezone);
  let startsAt = start.iso;
  let endsAt = end.iso;

  if (start.iso === undefined && start.reason === 'date-only')
    warnings.push('The page only gave a start date. Set the start time.');
  if (end.iso === undefined && end.reason === 'date-only')
    warnings.push('The page only gave an end date. Set the end time.');
  if ((start.iso && start.zoneGuessed) || (end.iso && end.zoneGuessed))
    warnings.push('The page didn’t say which time zone the times are in. Check them.');

  if (startsAt && endsAt) {
    const span = Date.parse(endsAt) - Date.parse(startsAt);
    if (span <= 0 || span > MAX_DURATION_MS) {
      endsAt = undefined;
      warnings.push('The end time found didn’t fit the start time, so it was left out.');
    }
  } else if (!startsAt && endsAt) {
    // An end with no start is more confusing than helpful in the form.
    endsAt = undefined;
  }

  const draft: DraftFields = {
    title,
    description: keep('description', cleanText(src['description'], 5000, true)),
    venueName: keep('venueName', cleanText(src['venueName'], 120)),
    address: keep('address', cleanText(src['address'], 200)),
    city: keep('city', cleanText(src['city'], 80)),
    country: country ? keep('country', country) : undefined,
    startsAt: keep('startsAt', startsAt),
    endsAt: keep('endsAt', endsAt),
    lineup: cleanLineup(src['lineup']),
    posterUrl:
      cleanImageUrl(src['posterUrl'], sourceUrl) ??
      cleanImageUrl(metadata?.ogImage ?? metadata?.['og:image'], sourceUrl),
    sourceUrl,
    warnings,
  };

  // Drop undefined keys so the JSON response only carries what was found.
  for (const k of Object.keys(draft) as (keyof DraftFields)[])
    if (draft[k] === undefined) delete draft[k];

  // Belt and braces: the result must satisfy the published response schema.
  EventImportDraftSchema.omit({ coverKey: true, coverUrl: true }).parse(draft);
  return draft;
}
