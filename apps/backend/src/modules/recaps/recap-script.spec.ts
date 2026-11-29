import { buildRecapScript, type RecapData } from './recap-script.js';

const base = (over: Partial<RecapData> = {}): RecapData => ({
  event: { title: 'Sunburn Arena', venueName: 'Jio Gardens', city: 'Mumbai', status: 'COMPLETED' },
  lineup: ['Nucleya', 'Ritviz', 'Prateek Kuhad'],
  clips: { total: 42, photos: 12, videos: 30, creators: 17 },
  topClips: [
    { displayName: 'Asha Rao', username: 'asha', watchSeconds: 754, viewers: 23 },
    { displayName: null, username: 'beatcam', watchSeconds: 410, viewers: 11 },
    { displayName: 'Dev', username: 'dev', watchSeconds: 98, viewers: 4 },
  ],
  pools: [{ sponsorName: 'Night Owl Presents', budgetMinor: 5_000_000, currency: 'INR' }],
  topEarners: [
    { displayName: 'Asha Rao', username: 'asha', amountMinor: 1_250_000, currency: 'INR' },
    { displayName: null, username: 'beatcam', amountMinor: 640_050, currency: 'INR' },
  ],
  earningsEstimated: false,
  tips: { count: 19, totals: [{ currency: 'INR', amountMinor: 380_000 }] },
  ...over,
});

const words = (s: string) => s.split(/\s+/).filter(Boolean).length;

describe('buildRecapScript', () => {
  it('writes a full recap from real data', () => {
    const s = buildRecapScript(base());
    expect(s).toContain('MUSO recap of Sunburn Arena at Jio Gardens, Mumbai.');
    expect(s).toContain('headlined by Nucleya, with Ritviz and Prateek Kuhad.');
    expect(s).toContain('42 clips from 17 different creators: 12 photos and 30 videos.');
    expect(s).toContain(
      'came from Asha Rao, with 12 minutes of verified watch time across 23 viewers.',
    );
    expect(s).toContain('beatcam and Dev round out the top three.');
    expect(s).toContain('Night Owl Presents backed creators with a 50,000 rupees reward pool');
    expect(s).toContain(
      'Top earner Asha Rao took home 12,500 rupees, followed by beatcam with 6,401 rupees.',
    );
    expect(s).toContain('19 tips worth 3,800 rupees');
    expect(s.endsWith('Relive every moment on MUSO.')).toBe(true);
  });

  it('fits a 30–60 second read (about 150 words a minute)', () => {
    const full = words(buildRecapScript(base()));
    expect(full).toBeGreaterThanOrEqual(60);
    expect(full).toBeLessThanOrEqual(160);
    const sparse = buildRecapScript(
      base({
        lineup: [],
        clips: { total: 0, photos: 0, videos: 0, creators: 0 },
        topClips: [],
        pools: [],
        topEarners: [],
        tips: { count: 0, totals: [] },
      }),
    );
    expect(words(sparse)).toBeGreaterThan(20);
  });

  it('handles an event with no clips, no pool and no tips gracefully', () => {
    const s = buildRecapScript(
      base({
        lineup: [],
        clips: { total: 0, photos: 0, videos: 0, creators: 0 },
        topClips: [],
        pools: [],
        topEarners: [],
        tips: { count: 0, totals: [] },
      }),
    );
    expect(s).toContain('No fan clips were posted this time');
    expect(s).not.toMatch(/pool|tip|headlined|most-watched|undefined|null|NaN/i);
  });

  it('speaks in the present tense while the event is live', () => {
    const s = buildRecapScript(
      base({
        event: { title: 'Lollapalooza', venueName: 'Mahalaxmi', city: 'Mumbai', status: 'LIVE' },
        clips: { total: 0, photos: 0, videos: 0, creators: 0 },
        topClips: [],
        topEarners: [],
        earningsEstimated: true,
      }),
    );
    expect(s).toContain('live MUSO update from Lollapalooza');
    expect(s).toContain('The show is headlined by');
    expect(s).toContain('capture the first moment');
    expect(s).toContain('is backing creators');
    expect(s).toContain('No clip has qualified for a share yet');
    expect(s).toContain('as it happens');
  });

  it('labels running-pool amounts as estimates', () => {
    const s = buildRecapScript(base({ earningsEstimated: true }));
    expect(s).toContain('Asha Rao leads the estimated payouts with 12,500 rupees');
    expect(s).not.toContain('took home');
  });

  it('says payouts are pending when a finished pool has no earners yet', () => {
    expect(buildRecapScript(base({ topEarners: [] }))).toContain(
      'Payouts are still being worked out.',
    );
  });

  it('uses display names, then usernames, and never emails', () => {
    const s = buildRecapScript(
      base({
        topClips: [
          { displayName: 'asha@example.com', username: 'asha', watchSeconds: 300, viewers: 5 },
          { displayName: null, username: null, watchSeconds: 200, viewers: 3 },
        ],
        topEarners: [],
        pools: [],
      }),
    );
    expect(s).toContain('came from asha, with 5 minutes');
    expect(s).toContain('In second place: a fan.');
    expect(s).not.toContain('@');
  });

  it('strips markup and line breaks from user-supplied names', () => {
    const s = buildRecapScript(
      base({
        event: {
          title: 'Late <break time="9s"/> Show\nPart 2',
          venueName: 'Blue Frog',
          city: 'Pune',
          status: 'COMPLETED',
        },
      }),
    );
    expect(s).not.toMatch(/[<>\n]/);
    expect(s).toContain('Late break time="9s"/ Show Part 2');
  });

  it('caps the lineup and clip list, and handles singulars', () => {
    const s = buildRecapScript(
      base({
        lineup: ['A', 'B', 'C', 'D', 'E', 'F'],
        clips: { total: 1, photos: 0, videos: 1, creators: 1 },
        topClips: [{ displayName: 'Solo', username: 'solo', watchSeconds: 61, viewers: 1 }],
        tips: { count: 1, totals: [{ currency: 'INR', amountMinor: 100 }] },
      }),
    );
    expect(s).toContain('headlined by A, with B, C, D and 2 more acts.');
    expect(s).toContain('Fans posted 1 video.');
    expect(s).toContain('came from Solo, with 1 minute of verified watch time.');
    expect(s).toContain('1 tip worth 1 rupee');
  });

  it('reads USDC pools and mixed currencies naturally', () => {
    const s = buildRecapScript(
      base({
        pools: [
          { sponsorName: 'Circle', budgetMinor: 25_000, currency: 'USD' },
          { sponsorName: 'Night Owl', budgetMinor: 1_000_000, currency: 'INR' },
        ],
        topEarners: [
          { displayName: 'Asha Rao', username: 'asha', amountMinor: 9_950, currency: 'USD' },
        ],
      }),
    );
    expect(s).toContain(
      '2 sponsor reward pools were on the table, worth 10,000 rupees and 250 dollars in USDC in total.',
    );
    expect(s).toContain('Top earner Asha Rao took home 100 dollars in USDC.');
  });

  it('is deterministic and rounds volatile numbers (the script is the cache key)', () => {
    const a = buildRecapScript(base());
    expect(buildRecapScript(base())).toBe(a);
    const moreSeconds = base();
    moreSeconds.topClips[0]!.watchSeconds += 20; // 754s → 774s: still "12 minutes"
    expect(buildRecapScript(moreSeconds)).toBe(a);
    const newClip = base({ clips: { total: 43, photos: 12, videos: 31, creators: 17 } });
    expect(buildRecapScript(newClip)).not.toBe(a);
  });

  it('describes long watch times in hours', () => {
    const s = buildRecapScript(
      base({
        topClips: [{ displayName: 'Asha', username: 'asha', watchSeconds: 5_700, viewers: 80 }],
      }),
    );
    expect(s).toContain('over an hour and a half of verified watch time');
  });
});
