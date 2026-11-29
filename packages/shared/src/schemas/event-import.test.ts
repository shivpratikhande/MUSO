import { describe, expect, it } from 'vitest';
import { EventImportDraftSchema, ImportEventRequestSchema } from '../index.js';

describe('ImportEventRequestSchema', () => {
  it('accepts http(s) links only', () => {
    expect(ImportEventRequestSchema.safeParse({ url: 'https://example.com/e/1' }).success).toBe(
      true,
    );
    expect(ImportEventRequestSchema.safeParse({ url: 'http://example.com' }).success).toBe(true);
    for (const url of [
      'ftp://example.com',
      'javascript:alert(1)',
      'example.com',
      '',
      'https://x.com/' + 'a'.repeat(600),
    ])
      expect(ImportEventRequestSchema.safeParse({ url }).success).toBe(false);
  });
});

describe('EventImportDraftSchema', () => {
  const base = {
    lineup: [],
    posterUrl: null,
    sourceUrl: 'https://example.com',
    warnings: [],
    coverKey: null,
    coverUrl: null,
  };

  it('allows an empty draft', () => {
    expect(EventImportDraftSchema.safeParse(base).success).toBe(true);
  });

  it('applies the event field rules to fields that are present', () => {
    expect(EventImportDraftSchema.safeParse({ ...base, title: 'ab' }).success).toBe(false);
    expect(EventImportDraftSchema.safeParse({ ...base, country: 'India' }).success).toBe(false);
    expect(
      EventImportDraftSchema.safeParse({ ...base, startsAt: '2026-12-13T19:00' }).success,
    ).toBe(false);
    expect(
      EventImportDraftSchema.safeParse({
        ...base,
        title: 'Night Market',
        country: 'in',
        startsAt: '2026-12-13T19:00:00Z',
      }).success,
    ).toBe(true);
  });
});
