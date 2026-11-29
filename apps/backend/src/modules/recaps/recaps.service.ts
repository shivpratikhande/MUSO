import {
  BadGatewayException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Prisma, type Event } from '@muso/database';
import { ERROR_CODES, eventStatus, type EventRecap } from '@muso/shared';
import { randomUUID } from 'node:crypto';
import { conflict, forbidden, notFound } from '../../common/errors.js';
import { PrismaService } from '../../database/prisma.service.js';
import { StorageService } from '../../storage/storage.service.js';
import type { RequestUser } from '../auth/auth.types.js';
import { RewardStandings } from '../rewards/reward-standings.service.js';
import { ElevenLabsError } from './elevenlabs.client.js';
import { ElevenLabsService } from './elevenlabs.service.js';
import { buildRecapScript, type RecapData, type RecapPerson } from './recap-script.js';

/**
 * A public GET refreshes an outdated recap at most this often. Explicit organizer/admin requests
 * (POST) always regenerate.
 */
export const RECAP_AUTO_REFRESH_MS = 30 * 60_000;

type RecapEvent = Pick<
  Event,
  | 'id'
  | 'organizerId'
  | 'title'
  | 'venueName'
  | 'city'
  | 'startsAt'
  | 'endsAt'
  | 'cancelledAt'
  | 'reviewStatus'
  | 'recapAudioKey'
  | 'recapScript'
  | 'recapGeneratedAt'
>;

const recapSelect = {
  id: true,
  organizerId: true,
  title: true,
  venueName: true,
  city: true,
  startsAt: true,
  endsAt: true,
  cancelledAt: true,
  reviewStatus: true,
  recapAudioKey: true,
  recapScript: true,
  recapGeneratedAt: true,
} as const satisfies Prisma.EventSelect;

/**
 * Event audio recap: aggregates the event's verified data, writes a script
 * (`buildRecapScript`) and has ElevenLabs voice it. The mp3 lives in the public bucket and is
 * cached on the event; the stored script is the cache key, so audio is only regenerated when
 * what would be said has changed (or an organizer/admin asks).
 */
@Injectable()
export class RecapsService {
  private readonly logger = new Logger(RecapsService.name);
  /** One generation per event at a time in this process; concurrent callers share it. */
  private readonly inFlight = new Map<string, Promise<EventRecap>>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly standings: RewardStandings,
    private readonly elevenLabs: ElevenLabsService,
  ) {}

  /** Public: approved events that are live or completed. */
  async get(eventId: string): Promise<EventRecap> {
    this.assertConfigured();
    const event = await this.prisma.event.findFirst({
      where: { id: eventId, deletedAt: null, reviewStatus: 'APPROVED' },
      select: recapSelect,
    });
    if (!event) throw notFound('That event');
    const now = new Date();
    this.assertRecappable(event, now);

    const script = buildRecapScript(await this.gather(event, now));
    const cached = this.toDto(event, script);
    if (cached?.status === 'READY') return cached;
    // Outdated but recent: serve it rather than paying for a new voice-over on every view.
    if (cached && now.getTime() - event.recapGeneratedAt!.getTime() < RECAP_AUTO_REFRESH_MS)
      return cached;

    try {
      return await this.generate(event, script);
    } catch (err) {
      if (cached) {
        this.logger.warn(
          `Recap refresh for event ${event.id} failed; serving the older one: ${(err as Error).message}`,
        );
        return cached;
      }
      throw err;
    }
  }

  /** Organizer of the event or an admin: generate or regenerate now. */
  async regenerate(eventId: string, user: RequestUser): Promise<EventRecap> {
    this.assertConfigured();
    const event = await this.prisma.event.findFirst({
      where: { id: eventId, deletedAt: null },
      select: recapSelect,
    });
    const isAdmin = user.roles.includes('ADMIN');
    const isOrganizer = event?.organizerId === user.id;
    // Same visibility rule as the events module: unapproved events don't exist for others.
    if (!event || (event.reviewStatus !== 'APPROVED' && !isOrganizer && !isAdmin))
      throw notFound('That event');
    if (!isOrganizer && !isAdmin)
      throw forbidden('Only the event’s organizer can refresh its recap');
    const now = new Date();
    this.assertRecappable(event, now);
    const script = buildRecapScript(await this.gather(event, now));
    return this.generate(event, script);
  }

  // ───────────────────────────── Generation ─────────────────────────────

  private generate(event: RecapEvent, script: string): Promise<EventRecap> {
    const running = this.inFlight.get(event.id);
    if (running) return running;
    const job = this.synthesizeAndStore(event, script).finally(() =>
      this.inFlight.delete(event.id),
    );
    this.inFlight.set(event.id, job);
    return job;
  }

  private async synthesizeAndStore(event: RecapEvent, script: string): Promise<EventRecap> {
    const client = this.elevenLabs.client!;
    let audio: Uint8Array;
    try {
      audio = await client.textToSpeech(script);
    } catch (err) {
      if (err instanceof ElevenLabsError) {
        this.logger.warn(`ElevenLabs failed for event ${event.id}: ${err.message} (${err.status})`);
        throw new BadGatewayException({
          code: ERROR_CODES.UPSTREAM_FAILED,
          message: `Couldn’t voice the recap: ${err.message}`,
        });
      }
      throw err;
    }

    // A fresh key per version: the public object is immutable and safely cacheable.
    const key = `recaps/${event.id}/${randomUUID()}.mp3`;
    await this.storage.uploadPublicFile(key, audio, 'audio/mpeg');
    const generatedAt = new Date();
    await this.prisma.event.update({
      where: { id: event.id },
      data: { recapAudioKey: key, recapScript: script, recapGeneratedAt: generatedAt },
    });
    if (event.recapAudioKey && event.recapAudioKey !== key)
      await this.storage.deletePublic(event.recapAudioKey);
    this.logger.log(`Recap generated for event ${event.id} (${audio.byteLength} bytes)`);
    return {
      status: 'READY',
      audioUrl: this.storage.publicUrl(key)!,
      script,
      generatedAt: generatedAt.toISOString(),
    };
  }

  // ───────────────────────────── Data ─────────────────────────────

  /** Everything the script talks about. Selects names only, never emails. */
  async gather(event: RecapEvent, now: Date): Promise<RecapData> {
    const visiblePost = {
      eventId: event.id,
      status: 'PUBLISHED',
      moderationStatus: 'VISIBLE',
      deletedAt: null,
    } as const satisfies Prisma.PostWhereInput;

    const [lineup, byType, creators, topClipRows, pools, tips] = await Promise.all([
      this.prisma.eventArtist.findMany({
        where: { eventId: event.id },
        orderBy: { position: 'asc' },
        select: { artist: { select: { stageName: true } } },
      }),
      this.prisma.post.groupBy({ by: ['type'], where: visiblePost, _count: { _all: true } }),
      this.prisma.post.groupBy({ by: ['authorId'], where: visiblePost }),
      // Server-verified watch time per clip (self-views excluded), as on the leaderboards.
      this.prisma.$queryRaw<{ post_id: string; author_id: string; ms: bigint; viewers: number }[]>(
        Prisma.sql`
          SELECT p.id AS post_id, p.author_id, SUM(q.qualified_ms)::bigint AS ms, COUNT(*)::int AS viewers
          FROM qualified_watch_time q JOIN posts p ON p.id = q.post_id
          WHERE p.event_id = ${event.id}::uuid AND p.status = 'PUBLISHED' AND p.deleted_at IS NULL
            AND p.moderation_status = 'VISIBLE' AND q.viewer_id <> p.author_id AND q.qualified_ms > 0
          GROUP BY p.id, p.author_id
          ORDER BY ms DESC, p.id ASC
          LIMIT 3`,
      ),
      this.prisma.rewardPool.findMany({
        where: { eventId: event.id, status: { in: ['FUNDED', 'DISTRIBUTED'] } },
        orderBy: { budgetMinor: 'desc' },
      }),
      this.prisma.paymentIntent.groupBy({
        by: ['currency'],
        where: { kind: 'TIP', status: 'SUCCEEDED', post: { eventId: event.id } },
        _sum: { amountMinor: true },
        _count: { _all: true },
      }),
    ]);

    // Top earners: final allocations for distributed pools, live estimates for running ones.
    const earned = new Map<string, { creatorId: string; currency: string; amountMinor: number }>();
    const add = (creatorId: string, currency: string, amountMinor: number) => {
      if (amountMinor <= 0) return;
      const k = `${creatorId}:${currency}`;
      const cur = earned.get(k) ?? { creatorId, currency, amountMinor: 0 };
      cur.amountMinor += amountMinor;
      earned.set(k, cur);
    };
    let estimated = false;
    const distributed = pools.filter((p) => p.status === 'DISTRIBUTED');
    if (distributed.length) {
      const allocs = await this.prisma.rewardAllocation.groupBy({
        by: ['poolId', 'creatorId'],
        where: { poolId: { in: distributed.map((p) => p.id) }, shareMinor: { gt: 0 } },
        _sum: { shareMinor: true },
      });
      const currency = new Map(distributed.map((p) => [p.id, p.currency]));
      for (const a of allocs) add(a.creatorId, currency.get(a.poolId)!, a._sum.shareMinor ?? 0);
    }
    for (const pool of pools.filter((p) => p.status === 'FUNDED')) {
      estimated = true;
      if (now < pool.startsAt) continue;
      const { standings } = await this.standings.compute(pool, now);
      for (const s of standings) add(s.creatorId, pool.currency, s.shareMinor);
    }
    const topEarners = [...earned.values()]
      .sort((a, b) => b.amountMinor - a.amountMinor || (a.creatorId < b.creatorId ? -1 : 1))
      .slice(0, 3);

    const userIds = [
      ...new Set([...topClipRows.map((r) => r.author_id), ...topEarners.map((e) => e.creatorId)]),
    ];
    const users = userIds.length
      ? await this.prisma.user.findMany({
          where: { id: { in: userIds } },
          select: { id: true, displayName: true, username: true },
        })
      : [];
    const names = new Map<string, RecapPerson>(
      users.map((u) => [u.id, { displayName: u.displayName, username: u.username }]),
    );
    const who = (id: string): RecapPerson => names.get(id) ?? { displayName: null, username: null };

    const count = (type: 'PHOTO' | 'VIDEO') =>
      byType.find((r) => r.type === type)?._count._all ?? 0;
    const photos = count('PHOTO');
    const videos = count('VIDEO');

    return {
      event: {
        title: event.title,
        venueName: event.venueName,
        city: event.city,
        status: eventStatus(event, now) === 'LIVE' ? 'LIVE' : 'COMPLETED',
      },
      lineup: lineup.map((l) => l.artist.stageName),
      clips: { total: photos + videos, photos, videos, creators: creators.length },
      topClips: topClipRows.map((r) => ({
        ...who(r.author_id),
        watchSeconds: Math.floor(Number(r.ms) / 1000),
        viewers: r.viewers,
      })),
      pools: pools.map((p) => ({
        sponsorName: p.sponsorName,
        budgetMinor: p.budgetMinor,
        currency: p.currency,
      })),
      topEarners: topEarners.map((e) => ({
        ...who(e.creatorId),
        amountMinor: e.amountMinor,
        currency: e.currency,
      })),
      earningsEstimated: estimated,
      tips: {
        count: tips.reduce((a, t) => a + t._count._all, 0),
        totals: tips.map((t) => ({ currency: t.currency, amountMinor: t._sum.amountMinor ?? 0 })),
      },
    };
  }

  // ───────────────────────────── Helpers ─────────────────────────────

  private toDto(event: RecapEvent, currentScript: string): EventRecap | null {
    if (!event.recapAudioKey || !event.recapScript || !event.recapGeneratedAt) return null;
    return {
      status: event.recapScript === currentScript ? 'READY' : 'STALE',
      audioUrl: this.storage.publicUrl(event.recapAudioKey)!,
      script: event.recapScript,
      generatedAt: event.recapGeneratedAt.toISOString(),
    };
  }

  private assertConfigured(): void {
    if (!this.elevenLabs.client)
      throw new ServiceUnavailableException({
        code: ERROR_CODES.NOT_CONFIGURED,
        message: 'Audio recaps aren’t configured on this server',
      });
  }

  private assertRecappable(event: RecapEvent, now: Date): void {
    const status = eventStatus(event, now);
    if (status === 'CANCELLED') throw conflict('This event was cancelled, so there’s no recap');
    if (status === 'UPCOMING') throw conflict('The recap is available once the event starts');
  }
}
