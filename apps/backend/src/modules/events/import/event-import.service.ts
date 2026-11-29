import { Injectable, Logger } from '@nestjs/common';
import type { EventImportDraft } from '@muso/shared';
import sharp from 'sharp';
import { badRequest, forbidden } from '../../../common/errors.js';
import { StorageService } from '../../../storage/storage.service.js';
import type { RequestUser } from '../../auth/auth.types.js';
import { FirecrawlClient, FirecrawlError } from './firecrawl.client.js';
import { EXTRACTION_PROMPT, EXTRACTION_SCHEMA, normalizeExtraction } from './normalize.js';
import { UnsafeUrlError, assertPublicUrl, type HostLookup } from './url-guard.js';

const POSTER_MAX_BYTES = 10 * 1024 * 1024;
const POSTER_TIMEOUT_MS = 10_000;
const POSTER_MAX_REDIRECTS = 3;

/**
 * "Import event from a link": scrapes a venue / ticketing / festival page with Firecrawl and
 * returns an unsaved draft for the create form. Nothing is written to the database; the
 * organizer still submits the normal form, and the event still goes through admin review.
 */
@Injectable()
export class EventImportService {
  private readonly logger = new Logger(EventImportService.name);
  /** Overridable in tests. */
  lookup: HostLookup | undefined;
  fetchImpl: typeof fetch = (...args) => fetch(...args);

  constructor(
    private readonly firecrawl: FirecrawlClient,
    private readonly storage: StorageService,
  ) {}

  async importFromUrl(url: string, user: RequestUser): Promise<EventImportDraft> {
    if (!user.emailVerified) throw forbidden('Verify your email before creating events');
    if (!this.firecrawl.configured) {
      this.logger.warn('Event import requested but FIRECRAWL_API_KEY is not set');
      throw badRequest('Event import isn’t configured on this server. Fill in the form instead.');
    }

    let target: URL;
    try {
      target = await assertPublicUrl(url, this.lookup);
    } catch (err) {
      if (err instanceof UnsafeUrlError) throw badRequest(err.message);
      throw err;
    }

    let scraped;
    try {
      scraped = await this.firecrawl.scrapeJson(
        target.toString(),
        EXTRACTION_SCHEMA as unknown as Record<string, unknown>,
        EXTRACTION_PROMPT,
      );
    } catch (err) {
      if (!(err instanceof FirecrawlError)) throw err;
      this.logger.warn(`Firecrawl scrape of ${target.host} failed: ${err.message}`);
      throw badRequest(
        err.status === 429
          ? 'Too many imports right now. Try again in a minute.'
          : 'We couldn’t read that page. Check the link, or fill in the form instead.',
      );
    }

    const draft = normalizeExtraction({
      json: scraped.json,
      metadata: scraped.metadata,
      sourceUrl: target.toString(),
    });

    const found = draft.title ?? draft.venueName ?? draft.startsAt ?? draft.city ?? draft.lineup[0];
    if (!found) throw badRequest('We couldn’t find event details on that page.');

    const cover = draft.posterUrl ? await this.copyPoster(draft.posterUrl, user.id) : null;
    if (draft.posterUrl && !cover)
      draft.warnings.push('The poster couldn’t be copied. Add a cover image yourself.');

    return { ...draft, coverKey: cover?.key ?? null, coverUrl: cover?.publicUrl ?? null };
  }

  /**
   * Downloads the poster (SSRF-checked on every redirect hop, size-capped), re-encodes it with
   * sharp (proves it is an image and strips metadata) and stores it in the public bucket under
   * the organizer's own `event-covers/<userId>/` prefix. Best effort: returns null on failure.
   */
  async copyPoster(
    posterUrl: string,
    userId: string,
  ): Promise<{ key: string; publicUrl: string } | null> {
    try {
      const bytes = await this.downloadImage(posterUrl);
      const webp = await sharp(bytes, { failOn: 'error', limitInputPixels: 40_000_000 })
        .rotate()
        .resize({ width: 1600, height: 1600, fit: 'inside', withoutEnlargement: true })
        .webp({ quality: 82 })
        .toBuffer();
      return await this.storage.uploadPublic(userId, 'EVENT_COVER', webp, 'image/webp');
    } catch (err) {
      this.logger.warn(`Poster import failed: ${(err as Error).message}`);
      return null;
    }
  }

  private async downloadImage(start: string): Promise<Uint8Array> {
    let url = start;
    // One deadline for the whole download, redirects included.
    const signal = AbortSignal.timeout(POSTER_TIMEOUT_MS);
    for (let hop = 0; hop <= POSTER_MAX_REDIRECTS; hop++) {
      const safe = await assertPublicUrl(url, this.lookup);
      const res = await this.fetchImpl(safe.toString(), {
        redirect: 'manual',
        headers: { Accept: 'image/avif,image/webp,image/png,image/jpeg,image/*;q=0.8' },
        signal,
      });
      if (res.status >= 300 && res.status < 400) {
        const next = res.headers.get('location');
        await res.body?.cancel();
        if (!next) throw new Error('redirect without location');
        url = new URL(next, safe).toString();
        continue;
      }
      if (!res.ok) throw new Error(`status ${res.status}`);
      const type = res.headers.get('content-type') ?? '';
      if (!type.startsWith('image/') || type.includes('svg')) throw new Error(`type ${type}`);
      const declared = Number(res.headers.get('content-length') ?? 0);
      if (declared > POSTER_MAX_BYTES) throw new Error('too large');
      return await readCapped(res, POSTER_MAX_BYTES);
    }
    throw new Error('too many redirects');
  }
}

async function readCapped(res: Response, max: number): Promise<Uint8Array> {
  if (!res.body) throw new Error('empty body');
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel();
      throw new Error('too large');
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}
