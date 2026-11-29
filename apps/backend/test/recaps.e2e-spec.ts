import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/bootstrap.js';
import { PrismaService } from '../src/database/prisma.service.js';
import { ElevenLabsError } from '../src/modules/recaps/elevenlabs.client.js';
import { ElevenLabsService } from '../src/modules/recaps/elevenlabs.service.js';
import { StorageService } from '../src/storage/storage.service.js';
import {
  cleanupTestUsers,
  makeArtist,
  makeOrganizer,
  makeUser,
  uniq,
  type TestUser,
} from './helpers.js';

const HOUR = 3_600_000;
const MP3 = new Uint8Array([0x49, 0x44, 0x33, 0x04, 0x00, 0x00, 0x00, 0x00]);

describe('Event audio recap (ElevenLabs faked)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const textToSpeech = vi.fn(async (_text: string) => MP3);
  // ElevenLabs is never called for real: the provider is replaced with this fake.
  const fake: { client: { textToSpeech: typeof textToSpeech } | null } = {
    client: { textToSpeech },
  };
  const http = () => request(app.getHttpServer());
  const postIds: string[] = [];
  /** Public-bucket writes, kept in memory so the suite doesn't depend on MinIO disk space. */
  const bucket = new Map<string, { body: Uint8Array; contentType: string }>();
  const keyOf = (url: string) => url.slice(url.indexOf('/recaps/') + 1);

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(ElevenLabsService)
      .useValue(fake)
      .compile();
    app = moduleRef.createNestApplication({ logger: false });
    configureApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    const storage = app.get(StorageService);
    vi.spyOn(storage, 'uploadPublicFile').mockImplementation(async (key, body, contentType) => {
      bucket.set(key, { body, contentType });
    });
    vi.spyOn(storage, 'deletePublic').mockImplementation(async (key) => {
      bucket.delete(key);
    });
  });
  beforeEach(() => {
    fake.client = { textToSpeech };
    textToSpeech.mockReset();
    textToSpeech.mockImplementation(async () => MP3);
  });
  afterAll(async () => {
    await prisma.qualifiedWatchTime.deleteMany({ where: { postId: { in: postIds } } });
    await cleanupTestUsers(prisma);
    await app.close();
  });

  const makeEvent = (organizer: TestUser, over: Record<string, unknown> = {}) =>
    prisma.event.create({
      data: {
        organizerId: organizer.id,
        title: 'Recap Night',
        description: 'x',
        venueName: 'Blue Frog',
        city: uniq('Pune'),
        country: 'IN',
        startsAt: new Date(Date.now() - 5 * HOUR),
        endsAt: new Date(Date.now() - HOUR),
        reviewStatus: 'APPROVED',
        ...over,
      },
    });
  const makePost = async (authorId: string, eventId: string, type: 'PHOTO' | 'VIDEO') => {
    const p = await prisma.post.create({
      data: {
        authorId,
        eventId,
        type,
        status: 'PUBLISHED',
        publishedAt: new Date(),
        rightsConfirmedAt: new Date(),
        clientRequestId: randomUUID(),
      },
    });
    postIds.push(p.id);
    return p;
  };

  it('voices a recap from real data, caches it, and refreshes only on change or request', async () => {
    const org = await makeOrganizer(app, prisma);
    const artist = await makeArtist(app, prisma, uniq('DJ '));
    const asha = await makeUser(app, prisma);
    const beat = await makeUser(app, prisma);
    const fan = await makeUser(app, prisma);
    await prisma.user.update({ where: { id: asha.id }, data: { displayName: 'Asha Rao' } });
    await prisma.user.update({
      where: { id: beat.id },
      data: { displayName: null, username: uniq('beatcam') },
    });
    const e = await makeEvent(org);
    await prisma.eventArtist.create({
      data: { eventId: e.id, artistId: artist.artistId, position: 0 },
    });

    const v1 = await makePost(asha.id, e.id, 'VIDEO');
    const v2 = await makePost(beat.id, e.id, 'VIDEO');
    await makePost(asha.id, e.id, 'PHOTO');
    await prisma.qualifiedWatchTime.createMany({
      data: [
        { postId: v1.id, viewerId: fan.id, qualifiedMs: 125_000 },
        { postId: v1.id, viewerId: beat.id, qualifiedMs: 60_000 },
        { postId: v2.id, viewerId: fan.id, qualifiedMs: 90_000 },
        // Self-views never count.
        { postId: v2.id, viewerId: beat.id, qualifiedMs: 900_000 },
      ],
    });
    const pool = await prisma.rewardPool.create({
      data: {
        eventId: e.id,
        creatorId: org.id,
        title: 'Best clips',
        sponsorName: 'Night Owl Presents',
        budgetMinor: 1_000_000,
        startsAt: e.startsAt,
        endsAt: e.endsAt,
        status: 'DISTRIBUTED',
        distributedAt: new Date(),
      },
    });
    await prisma.rewardAllocation.createMany({
      data: [
        {
          poolId: pool.id,
          postId: v1.id,
          creatorId: asha.id,
          qualifiedMs: 185_000n,
          qualifiedViewers: 2,
          shareMinor: 600_000,
        },
        {
          poolId: pool.id,
          postId: v2.id,
          creatorId: beat.id,
          qualifiedMs: 90_000n,
          qualifiedViewers: 1,
          shareMinor: 400_000,
        },
      ],
    });
    await prisma.paymentIntent.create({
      data: {
        payerId: fan.id,
        payeeId: asha.id,
        postId: v1.id,
        kind: 'TIP',
        amountMinor: 25_000,
        feeBps: 500,
        status: 'SUCCEEDED',
        provider: 'sandbox',
        idempotencyKey: randomUUID(),
        expiresAt: new Date(Date.now() + HOUR),
        succeededAt: new Date(),
      },
    });

    // Public: no token needed.
    const first = await http().get(`/v1/events/${e.id}/recap`).expect(200);
    const r = first.body.data;
    expect(r.status).toBe('READY');
    expect(r.audioUrl).toMatch(new RegExp(`/recaps/${e.id}/[0-9a-f-]+\\.mp3$`));
    expect(r.script).toContain('MUSO recap of Recap Night at Blue Frog');
    expect(r.script).toContain(artist.stageName);
    expect(r.script).toContain('3 clips from 2 different creators: 1 photo and 2 videos.');
    expect(r.script).toContain(
      'came from Asha Rao, with 3 minutes of verified watch time across 2 viewers.',
    );
    expect(r.script).toContain(
      'Night Owl Presents backed creators with a 10,000 rupees reward pool',
    );
    expect(r.script).toContain('Top earner Asha Rao took home 6,000 rupees');
    expect(r.script).toContain('1 tip worth 250 rupees');
    expect(r.script).not.toContain('@');
    expect(textToSpeech).toHaveBeenCalledTimes(1);
    expect(textToSpeech).toHaveBeenCalledWith(r.script);

    // The mp3 is stored in the public bucket under the URL's key.
    expect(bucket.get(keyOf(r.audioUrl))).toEqual({ body: MP3, contentType: 'audio/mpeg' });

    // Cached: same data, no new voice-over.
    const again = await http().get(`/v1/events/${e.id}/recap`).expect(200);
    expect(again.body.data).toEqual(r);
    expect(textToSpeech).toHaveBeenCalledTimes(1);

    // Data changed, but the last recap is recent: serve it as STALE instead of re-voicing.
    await makePost(fan.id, e.id, 'PHOTO');
    const stale = await http().get(`/v1/events/${e.id}/recap`).expect(200);
    expect(stale.body.data).toMatchObject({
      status: 'STALE',
      audioUrl: r.audioUrl,
      script: r.script,
    });
    expect(textToSpeech).toHaveBeenCalledTimes(1);

    // Only the organizer (or an admin) can force a refresh.
    await http().post(`/v1/events/${e.id}/recap`).expect(401);
    await http().post(`/v1/events/${e.id}/recap`).set(fan.auth).expect(403);
    const fresh = await http().post(`/v1/events/${e.id}/recap`).set(org.auth).expect(200);
    expect(fresh.body.data.status).toBe('READY');
    expect(fresh.body.data.script).toContain('4 clips from 3 different creators');
    expect(fresh.body.data.audioUrl).not.toBe(r.audioUrl);
    expect(textToSpeech).toHaveBeenCalledTimes(2);
    // The previous version is removed from storage.
    expect(bucket.has(keyOf(r.audioUrl))).toBe(false);
    expect(bucket.has(keyOf(fresh.body.data.audioUrl))).toBe(true);

    const admin = await makeUser(app, prisma, { roles: ['ADMIN'] });
    await http().post(`/v1/events/${e.id}/recap`).set(admin.auth).expect(200);

    const stored = await prisma.event.findUniqueOrThrow({ where: { id: e.id } });
    expect(stored.recapAudioKey).toMatch(/^recaps\//);
    expect(stored.recapGeneratedAt).not.toBeNull();
  });

  it('auto-refreshes an outdated recap after the cooldown', async () => {
    const org = await makeOrganizer(app, prisma);
    const e = await makeEvent(org);
    const first = await http().get(`/v1/events/${e.id}/recap`).expect(200);
    expect(first.body.data.script).toContain('No fan clips were posted this time');
    await makePost(org.id, e.id, 'PHOTO');
    await prisma.event.update({
      where: { id: e.id },
      data: { recapGeneratedAt: new Date(Date.now() - 31 * 60_000) },
    });
    const next = await http().get(`/v1/events/${e.id}/recap`).expect(200);
    expect(next.body.data.status).toBe('READY');
    expect(next.body.data.script).toContain('Fans posted 1 photo.');
    expect(textToSpeech).toHaveBeenCalledTimes(2);
  });

  it('works while live, but not before the event starts, after a cancellation, or before approval', async () => {
    const org = await makeOrganizer(app, prisma);
    const live = await makeEvent(org, { endsAt: new Date(Date.now() + HOUR) });
    const res = await http().get(`/v1/events/${live.id}/recap`).expect(200);
    expect(res.body.data.script).toContain('live MUSO update');

    const upcoming = await makeEvent(org, {
      startsAt: new Date(Date.now() + HOUR),
      endsAt: new Date(Date.now() + 3 * HOUR),
    });
    const early = await http().get(`/v1/events/${upcoming.id}/recap`).expect(409);
    expect(early.body.error.code).toBe('CONFLICT');
    await http().post(`/v1/events/${upcoming.id}/recap`).set(org.auth).expect(409);

    const cancelled = await makeEvent(org, { cancelledAt: new Date() });
    await http().get(`/v1/events/${cancelled.id}/recap`).expect(409);

    const pending = await makeEvent(org, { reviewStatus: 'PENDING' });
    await http().get(`/v1/events/${pending.id}/recap`).expect(404);
    const stranger = await makeUser(app, prisma);
    await http().post(`/v1/events/${pending.id}/recap`).set(stranger.auth).expect(404);
    // Its organizer can still generate one.
    await http().post(`/v1/events/${pending.id}/recap`).set(org.auth).expect(200);

    await http().get(`/v1/events/${randomUUID()}/recap`).expect(404);
  });

  it('answers NOT_CONFIGURED without an ElevenLabs key', async () => {
    const org = await makeOrganizer(app, prisma);
    const e = await makeEvent(org);
    fake.client = null;
    const get = await http().get(`/v1/events/${e.id}/recap`).expect(503);
    expect(get.body.error).toMatchObject({
      code: 'NOT_CONFIGURED',
      message: 'Audio recaps aren’t configured on this server',
    });
    const post = await http().post(`/v1/events/${e.id}/recap`).set(org.auth).expect(503);
    expect(post.body.error.code).toBe('NOT_CONFIGURED');
  });

  it('reports ElevenLabs failures as UPSTREAM_FAILED and saves nothing', async () => {
    const org = await makeOrganizer(app, prisma);
    const e = await makeEvent(org);
    textToSpeech.mockRejectedValue(new ElevenLabsError('ElevenLabs rejected the API key', 401));
    const res = await http().get(`/v1/events/${e.id}/recap`).expect(502);
    expect(res.body.error.code).toBe('UPSTREAM_FAILED');
    expect(res.body.error.message).toContain('rejected the API key');
    const stored = await prisma.event.findUniqueOrThrow({ where: { id: e.id } });
    expect(stored.recapAudioKey).toBeNull();
  });
});
