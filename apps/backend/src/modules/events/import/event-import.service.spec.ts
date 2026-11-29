import { BadRequestException, ForbiddenException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import sharp from 'sharp';
import type { Env } from '../../../config/env.js';
import type { StorageService } from '../../../storage/storage.service.js';
import type { RequestUser } from '../../auth/auth.types.js';
import { EventImportService } from './event-import.service.js';
import { FirecrawlClient } from './firecrawl.client.js';

const organizer: RequestUser = {
  id: '01a1b037-5e8c-7069-a860-924419b8670d',
  email: 'org@example.com',
  roles: ['ORGANIZER'],
  emailVerified: true,
};

const config = (key?: string) =>
  ({
    get: (k: keyof Env) =>
      ({ FIRECRAWL_API_KEY: key, FIRECRAWL_API_URL: 'https://api.firecrawl.dev' })[
        k as 'FIRECRAWL_API_KEY'
      ],
  }) as unknown as ConfigService<Env, true>;

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });

const firecrawlOk = (extracted: unknown, metadata: Record<string, unknown> = {}) =>
  json({ success: true, data: { json: extracted, metadata } });

function setup(opts: { key?: string | null; firecrawl?: () => Promise<Response> } = {}) {
  const client = new FirecrawlClient(
    config(opts.key === null ? undefined : (opts.key ?? 'fc-test')),
  );
  const firecrawlFetch = vi.fn(opts.firecrawl ?? (async () => firecrawlOk({ title: 'Gig' })));
  client.fetchImpl = firecrawlFetch as unknown as typeof fetch;
  const storage = {
    uploadPublic: vi.fn(async (userId: string) => ({
      key: `event-covers/${userId}/abc.webp`,
      publicUrl: `https://cdn.example.com/event-covers/${userId}/abc.webp`,
    })),
  };
  const service = new EventImportService(client, storage as unknown as StorageService);
  service.lookup = async () => ['93.184.216.34'];
  const posterFetch = vi.fn<typeof fetch>();
  service.fetchImpl = posterFetch;
  return { service, firecrawlFetch, storage, posterFetch };
}

describe('EventImportService', () => {
  it('says import is not configured when FIRECRAWL_API_KEY is missing', async () => {
    const { service, firecrawlFetch } = setup({ key: null });
    const err = await service.importFromUrl('https://example.com/e', organizer).catch((e) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect(err.getResponse()).toMatchObject({
      code: 'VALIDATION_FAILED',
      message: expect.stringMatching(/isn’t configured/),
    });
    expect(firecrawlFetch).not.toHaveBeenCalled();
  });

  it('requires a verified email, like event creation', async () => {
    const { service } = setup();
    await expect(
      service.importFromUrl('https://example.com/e', { ...organizer, emailVerified: false }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it.each(['http://localhost/', 'http://169.254.169.254/latest', 'http://10.0.0.2/'])(
    'blocks %s before calling Firecrawl',
    async (url) => {
      const { service, firecrawlFetch } = setup();
      await expect(service.importFromUrl(url, organizer)).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(firecrawlFetch).not.toHaveBeenCalled();
    },
  );

  it('blocks hosts that resolve to private addresses', async () => {
    const { service, firecrawlFetch } = setup();
    service.lookup = async () => ['192.168.1.1'];
    await expect(
      service.importFromUrl('https://sneaky.example.com/', organizer),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(firecrawlFetch).not.toHaveBeenCalled();
  });

  it('scrapes with JSON extraction, normalises, and copies the poster', async () => {
    const png = await sharp({
      create: { width: 40, height: 60, channels: 3, background: '#336699' },
    })
      .png()
      .toBuffer();
    const { service, firecrawlFetch, storage, posterFetch } = setup({
      firecrawl: async () =>
        firecrawlOk({
          title: 'Night Market Live',
          venueName: 'Jio Garden',
          city: 'Mumbai',
          country: 'India',
          startsAt: '2026-12-13T19:00:00+05:30',
          endsAt: '2026-12-13T23:00:00+05:30',
          lineup: ['Prateek Kuhad'],
          posterUrl: 'https://cdn.example.com/poster.png',
        }),
    });
    posterFetch
      .mockResolvedValueOnce(
        new Response(null, { status: 302, headers: { location: '/real-poster.png' } }),
      )
      .mockResolvedValueOnce(
        new Response(png, { status: 200, headers: { 'content-type': 'image/png' } }),
      );

    const draft = await service.importFromUrl('https://tickets.example.com/e/1', organizer);

    const [endpoint, init] = firecrawlFetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(endpoint).toBe('https://api.firecrawl.dev/v2/scrape');
    expect((init.headers as Record<string, string>)['Authorization']).toBe('Bearer fc-test');
    const body = JSON.parse(init.body as string);
    expect(body.url).toBe('https://tickets.example.com/e/1');
    expect(body.formats).toEqual([
      { type: 'json', schema: expect.any(Object), prompt: expect.any(String) },
    ]);

    expect(posterFetch.mock.calls.map((c) => c[0])).toEqual([
      'https://cdn.example.com/poster.png',
      'https://cdn.example.com/real-poster.png',
    ]);
    expect(storage.uploadPublic).toHaveBeenCalledWith(
      organizer.id,
      'EVENT_COVER',
      expect.any(Buffer),
      'image/webp',
    );
    expect(draft).toMatchObject({
      title: 'Night Market Live',
      country: 'IN',
      startsAt: '2026-12-13T13:30:00.000Z',
      lineup: ['Prateek Kuhad'],
      posterUrl: 'https://cdn.example.com/poster.png',
      coverKey: `event-covers/${organizer.id}/abc.webp`,
      coverUrl: expect.stringContaining('abc.webp'),
      sourceUrl: 'https://tickets.example.com/e/1',
      warnings: [],
    });
  });

  it('still returns the draft when the poster cannot be copied', async () => {
    const { service, storage, posterFetch } = setup({
      firecrawl: async () => firecrawlOk({ title: 'Gig', posterUrl: 'http://10.0.0.9/p.jpg' }),
    });
    const draft = await service.importFromUrl('https://example.com/e', organizer);
    expect(posterFetch).not.toHaveBeenCalled(); // SSRF guard on the poster URL too
    expect(storage.uploadPublic).not.toHaveBeenCalled();
    expect(draft.coverKey).toBeNull();
    expect(draft.warnings).toEqual([expect.stringMatching(/poster/)]);
  });

  it('refuses a poster that is not an image', async () => {
    const { service, storage, posterFetch } = setup({
      firecrawl: async () => firecrawlOk({ title: 'Gig', posterUrl: 'https://cdn.example.com/x' }),
    });
    posterFetch.mockResolvedValueOnce(
      new Response('<html></html>', { status: 200, headers: { 'content-type': 'text/html' } }),
    );
    const draft = await service.importFromUrl('https://example.com/e', organizer);
    expect(storage.uploadPublic).not.toHaveBeenCalled();
    expect(draft.coverKey).toBeNull();
  });

  it('turns Firecrawl failures into a friendly error', async () => {
    const { service } = setup({
      firecrawl: async () => json({ success: false, error: 'Insufficient credits' }, 402),
    });
    await expect(service.importFromUrl('https://example.com/e', organizer)).rejects.toThrow(
      /couldn’t read that page/,
    );
  });

  it('handles network errors and malformed Firecrawl responses', async () => {
    const down = setup({
      firecrawl: async () => {
        throw new TypeError('fetch failed');
      },
    });
    await expect(down.service.importFromUrl('https://example.com/e', organizer)).rejects.toThrow(
      BadRequestException,
    );
    const weird = setup({ firecrawl: async () => new Response('<html>', { status: 200 }) });
    await expect(weird.service.importFromUrl('https://example.com/e', organizer)).rejects.toThrow(
      BadRequestException,
    );
  });

  it('says so when the page has no event details', async () => {
    const { service } = setup({ firecrawl: async () => firecrawlOk({ title: null, lineup: [] }) });
    await expect(service.importFromUrl('https://example.com/e', organizer)).rejects.toThrow(
      /couldn’t find event details/,
    );
  });
});
