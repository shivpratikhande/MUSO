import { CreateEventSchema, EventImportDraftSchema } from '@muso/shared';
import { toCountryCode } from './countries.js';
import { coerceDate, normalizeExtraction } from './normalize.js';

const sourceUrl = 'https://tickets.example.com/events/night-market';

describe('normalizeExtraction', () => {
  it('maps good output to a draft the create form accepts', () => {
    const draft = normalizeExtraction({
      sourceUrl,
      json: {
        title: '  Night Market Live  ',
        description: 'Open-air set\r\n\r\n\r\n\r\nwith   guests',
        venueName: 'Jio Garden',
        address: 'BKC, Bandra East',
        city: 'Mumbai',
        country: 'India',
        startsAt: '2026-12-13T19:00:00+05:30',
        endsAt: '2026-12-13T23:30:00+05:30',
        timezone: 'Asia/Kolkata',
        lineup: ['Prateek Kuhad', 'The Local Train', 'prateek kuhad', '  '],
        posterUrl: '/img/poster.jpg',
      },
      metadata: { title: 'ignored', ogImage: 'https://cdn.example.com/og.jpg' },
    });

    expect(draft).toEqual({
      title: 'Night Market Live',
      description: 'Open-air set\n\nwith guests',
      venueName: 'Jio Garden',
      address: 'BKC, Bandra East',
      city: 'Mumbai',
      country: 'IN',
      startsAt: '2026-12-13T13:30:00.000Z',
      endsAt: '2026-12-13T18:00:00.000Z',
      lineup: ['Prateek Kuhad', 'The Local Train'],
      posterUrl: 'https://tickets.example.com/img/poster.jpg',
      sourceUrl,
      warnings: [],
    });
    // Compatible with CreateEventInput and the published response schema.
    expect(CreateEventSchema.safeParse(draft).success).toBe(true);
    expect(
      EventImportDraftSchema.safeParse({ ...draft, coverKey: null, coverUrl: null }).success,
    ).toBe(true);
  });

  it('converts naive local times using the venue time zone', () => {
    const draft = normalizeExtraction({
      sourceUrl,
      json: {
        title: 'Winter Fest',
        startsAt: '2026-12-13T19:00',
        endsAt: '2026-12-14 02:00:00',
        timezone: 'Europe/Berlin',
        lineup: [],
      },
    });
    expect(draft.startsAt).toBe('2026-12-13T18:00:00.000Z');
    expect(draft.endsAt).toBe('2026-12-14T01:00:00.000Z');
    expect(draft.warnings).toEqual([]);
  });

  it('keeps partial output and leaves missing fields out', () => {
    const draft = normalizeExtraction({
      sourceUrl,
      json: { title: 'Sunburn Arena', city: 'Pune', startsAt: '2026-12-20', lineup: null },
      metadata: { 'og:image': 'https://cdn.example.com/og.jpg' },
    });
    expect(draft).toEqual({
      title: 'Sunburn Arena',
      city: 'Pune',
      lineup: [],
      posterUrl: 'https://cdn.example.com/og.jpg',
      sourceUrl,
      warnings: ['The page only gave a start date. Set the start time.'],
    });
  });

  it('flags times with no time zone and reads them as UTC', () => {
    const draft = normalizeExtraction({
      sourceUrl,
      json: { title: 'Gig', startsAt: '2026-12-20T21:00:00', lineup: [] },
    });
    expect(draft.startsAt).toBe('2026-12-20T21:00:00.000Z');
    expect(draft.warnings).toEqual([expect.stringMatching(/time zone/)]);
  });

  it('drops an end that is before the start or more than 14 days later', () => {
    const before = normalizeExtraction({
      sourceUrl,
      json: { title: 'Gig', startsAt: '2026-12-20T21:00:00Z', endsAt: '2026-12-20T20:00:00Z' },
    });
    expect(before.startsAt).toBe('2026-12-20T21:00:00.000Z');
    expect(before.endsAt).toBeUndefined();
    expect(before.warnings).toEqual([expect.stringMatching(/end time/)]);

    const tooLong = normalizeExtraction({
      sourceUrl,
      json: { title: 'Gig', startsAt: '2026-12-01T10:00:00Z', endsAt: '2027-01-30T10:00:00Z' },
    });
    expect(tooLong.endsAt).toBeUndefined();
  });

  it('caps string lengths to the schema limits', () => {
    const draft = normalizeExtraction({
      sourceUrl,
      json: {
        title: 'T'.repeat(300),
        description: 'D'.repeat(9000),
        venueName: 'V'.repeat(500),
        address: 'A'.repeat(500),
        city: 'C'.repeat(200),
        lineup: Array.from({ length: 80 }, (_, i) => `Artist ${i} ${'x'.repeat(200)}`),
      },
    });
    expect(draft.title).toHaveLength(100);
    expect(draft.description).toHaveLength(5000);
    expect(draft.venueName).toHaveLength(120);
    expect(draft.address).toHaveLength(200);
    expect(draft.city).toHaveLength(80);
    expect(draft.lineup).toHaveLength(50);
    expect(draft.lineup.every((n) => n.length <= 100)).toBe(true);
  });

  it('survives garbage output without throwing', () => {
    for (const json of [
      null,
      undefined,
      'a string',
      42,
      [],
      [{ title: 'in an array' }],
      {
        title: 'ab', // too short
        description: { nested: true },
        venueName: 123,
        address: ['x'],
        city: 'null',
        country: 'Atlantis',
        startsAt: 'next friday',
        endsAt: '2026-02-31T10:00:00Z',
        timezone: 'Mars/Olympus',
        lineup: 'not an array',
        posterUrl: 'javascript:alert(1)',
      },
      { startsAt: '1970-01-01T00:00:00Z', lineup: [null, 3, { name: 'Real Artist' }, { x: 1 }] },
    ]) {
      const draft = normalizeExtraction({ sourceUrl, json, metadata: null });
      expect(draft.sourceUrl).toBe(sourceUrl);
      expect(draft.title).toBeUndefined();
      expect(draft.venueName).toBeUndefined();
      expect(draft.country).toBeUndefined();
      expect(draft.startsAt).toBeUndefined();
      expect(draft.posterUrl).toBeNull();
      expect(Array.isArray(draft.lineup)).toBe(true);
      expect(
        EventImportDraftSchema.safeParse({ ...draft, coverKey: null, coverUrl: null }).success,
      ).toBe(true);
    }
    expect(
      normalizeExtraction({ sourceUrl, json: { lineup: [null, { name: 'Real Artist' }] } }).lineup,
    ).toEqual(['Real Artist']);
  });

  it('falls back to the page title when the extraction has none', () => {
    const draft = normalizeExtraction({
      sourceUrl,
      json: { title: null, lineup: [] },
      metadata: { title: 'Lollapalooza India 2027' },
    });
    expect(draft.title).toBe('Lollapalooza India 2027');
  });
});

describe('coerceDate', () => {
  it('accepts offsets with or without a colon, and Z', () => {
    expect(coerceDate('2026-12-13T19:00:00+0530').iso).toBe('2026-12-13T13:30:00.000Z');
    expect(coerceDate('2026-12-13T19:00Z').iso).toBe('2026-12-13T19:00:00.000Z');
    expect(coerceDate('Sun, 13 Dec 2026 19:00:00 GMT').iso).toBe('2026-12-13T19:00:00.000Z');
  });

  it('handles DST transitions in the venue zone', () => {
    // New York: EDT (-4) in July, EST (-5) in December.
    expect(coerceDate('2026-07-04T20:00', 'America/New_York').iso).toBe('2026-07-05T00:00:00.000Z');
    expect(coerceDate('2026-12-04T20:00', 'America/New_York').iso).toBe('2026-12-05T01:00:00.000Z');
  });

  it('rejects ambiguous or impossible values', () => {
    expect(coerceDate('December 13, 8pm').iso).toBeUndefined();
    expect(coerceDate('2026-13-01T10:00').iso).toBeUndefined();
    expect(coerceDate('2026-02-30T10:00').iso).toBeUndefined();
    expect(coerceDate('').iso).toBeUndefined();
    expect(coerceDate(1765650000000).iso).toBeUndefined();
  });
});

describe('toCountryCode', () => {
  it.each([
    ['IN', 'IN'],
    ['in', 'IN'],
    ['India', 'IN'],
    ['united states', 'US'],
    ['USA', 'US'],
    ['UK', 'GB'],
    ['England', 'GB'],
    ['Deutschland', undefined],
    ['Germany', 'DE'],
    ['The Netherlands', 'NL'],
    ['Côte d’Ivoire', 'CI'],
    ['Bosnia and Herzegovina', 'BA'],
    ['EU', undefined],
    ['ZZ', undefined],
    ['Atlantis', undefined],
    [42, undefined],
  ])('%s → %s', (input, expected) => {
    expect(toCountryCode(input)).toBe(expected);
  });
});
