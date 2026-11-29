import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { z } from 'zod';
import type { Env } from '../../../config/env.js';
import type { ScrapeMetadata } from './normalize.js';

/** Firecrawl's own scrape timeout. Pages with heavy JS can take a while. */
const SCRAPE_TIMEOUT_MS = 30_000;

export class FirecrawlError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'FirecrawlError';
  }
}

const ScrapeResponseSchema = z.object({
  success: z.boolean(),
  data: z
    .object({
      json: z.unknown().optional(),
      metadata: z.record(z.string(), z.unknown()).optional(),
    })
    .loose()
    .optional(),
  error: z.string().optional(),
});

export interface ScrapeJsonResult {
  json: unknown;
  metadata: ScrapeMetadata | null;
}

/**
 * Minimal client for Firecrawl's v2 scrape API with JSON-format (LLM) extraction:
 * `POST /v2/scrape { url, formats: [{ type: 'json', schema, prompt }] }`.
 * A plain fetch keeps the dependency surface small; the request mirrors what the official
 * `@mendable/firecrawl-js` SDK sends.
 */
@Injectable()
export class FirecrawlClient {
  private readonly apiKey: string | undefined;
  private readonly baseUrl: string;
  /** Overridable in tests. */
  fetchImpl: typeof fetch = (...args) => fetch(...args);

  constructor(config: ConfigService<Env, true>) {
    this.apiKey = config.get('FIRECRAWL_API_KEY', { infer: true });
    this.baseUrl = config.get('FIRECRAWL_API_URL', { infer: true }).replace(/\/+$/, '');
  }

  get configured(): boolean {
    return !!this.apiKey;
  }

  async scrapeJson(
    url: string,
    schema: Record<string, unknown>,
    prompt: string,
  ): Promise<ScrapeJsonResult> {
    if (!this.apiKey) throw new FirecrawlError('Firecrawl API key is not set');
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.baseUrl}/v2/scrape`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          url,
          formats: [{ type: 'json', schema, prompt }],
          onlyMainContent: false, // venue/date details often sit in headers and sidebars
          blockAds: true,
          removeBase64Images: true,
          timeout: SCRAPE_TIMEOUT_MS,
        }),
        signal: AbortSignal.timeout(SCRAPE_TIMEOUT_MS + 5_000),
      });
    } catch (err) {
      throw new FirecrawlError(`request failed: ${(err as Error).message}`);
    }

    let body: unknown;
    try {
      body = await res.json();
    } catch {
      body = undefined;
    }
    const parsed = ScrapeResponseSchema.safeParse(body);
    if (!res.ok || !parsed.success || !parsed.data.success) {
      const detail = parsed.success ? parsed.data.error : undefined;
      throw new FirecrawlError(
        `scrape failed (${res.status})${detail ? `: ${detail}` : ''}`,
        res.status,
      );
    }
    return {
      json: parsed.data.data?.json ?? null,
      metadata: (parsed.data.data?.metadata as ScrapeMetadata | undefined) ?? null,
    };
  }
}
