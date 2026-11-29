/**
 * LIVE: the MUSO buyer agent pays for a clip over x402 on **Solana devnet**, through the real
 * x402.org facilitator (which pays the network fee). Skipped by `pnpm test:e2e` unless the LIVE_* vars are set. Run with:
 *
 *   LIVE_AGENT_SOLANA_KEY=<path to agent keypair JSON> LIVE_SOLANA_PAY_TO=<treasury address> \
 *   LIVE_SOLANA_ASSET=<mint, optional> pnpm --filter @muso/backend exec vitest run \
 *     -c vitest.config.e2e.ts x402-solana.live
 *
 * The agent wallet needs the payment token (USDC, or LIVE_SOLANA_ASSET) and no SOL; the
 * treasury needs a token account for that mint.
 */
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';

const DEVNET = 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1';
const keyPath = process.env['LIVE_AGENT_SOLANA_KEY'];
const payTo = process.env['LIVE_SOLANA_PAY_TO'];
const live = Boolean(keyPath && payTo);

describe.runIf(live)('x402 on Solana devnet: the agent buys a clip (live)', () => {
  let app: INestApplication;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let prisma: any;
  let helpers: typeof import('./helpers.js');

  beforeAll(async () => {
    // setup-env.ts points x402 at Hedera; switch this run to Solana before the app loads.
    process.env['X402_NETWORK'] = DEVNET;
    process.env['X402_PAY_TO'] = payTo;
    process.env['X402_FACILITATOR_URL'] = 'https://x402.org/facilitator';
    if (process.env['LIVE_SOLANA_ASSET'])
      process.env['X402_SOLANA_ASSET'] = process.env['LIVE_SOLANA_ASSET'];
    helpers = await import('./helpers.js');
    ({ app, prisma } = await helpers.createTestApp());
    await app.listen(4000); // PUBLIC_API_URL is http://localhost:4000 in tests
  });
  afterAll(async () => {
    if (prisma) await helpers.cleanupTestUsers(prisma);
    await app?.close();
  });

  it('settles a real USDC payment and credits the creator', async () => {
    const { jpegWithGps } = await import('./media-fixtures.js');
    const author = await helpers.makeUser(app, prisma);
    const key = await helpers.uploadOriginal(
      app,
      author,
      'PHOTO',
      await jpegWithGps(),
      'image/jpeg',
    );
    const created = await request(app.getHttpServer())
      .post('/v1/posts')
      .set(author.auth)
      .send({
        clientRequestId: randomUUID(),
        mediaKey: key,
        type: 'PHOTO',
        caption: 'Encore from the front row',
        rightsConfirmed: true,
        pricing: { mode: 'PAY_TO_UNLOCK', priceMinor: 4_900 }, // ₹49 → $0.59
      })
      .expect(201);
    const postId = (await helpers.waitForPost(app, author, created.body.data.id)).id as string;

    const wk = await request(app.getHttpServer()).get('/.well-known/x402').expect(200);
    expect(wk.body.network).toBe(DEVNET);

    // Run the real agent CLI against this server.
    const secret = readFileSync(keyPath!, 'utf8');
    const out = await new Promise<string>((resolve, reject) => {
      const child = spawn('pnpm', ['--filter', '@muso/agent', 'start'], {
        cwd: new URL('../../..', import.meta.url).pathname,
        env: {
          ...process.env,
          MUSO_API_URL: 'http://localhost:4000',
          AGENT_NETWORK: DEVNET,
          SOLANA_PRIVATE_KEY: secret,
          AGENT_MAX_ITEMS: '1',
          AGENT_QUERY: 'encore',
          AGENT_DRY_RUN: 'false',
          AGENT_ALLOWED_ASSETS: process.env['LIVE_SOLANA_ASSET'] ?? '',
        },
      });
      let log = '';
      child.stdout.on('data', (d) => (log += d));
      child.stderr.on('data', (d) => (log += d));
      child.on('close', (code) => (code === 0 ? resolve(log) : reject(new Error(log))));
    });
    console.log(out);
    expect(out).toMatch(/settled on Solana/);

    const intent = await prisma.paymentIntent.findFirst({
      where: { provider: 'solana-x402', postId },
    });
    expect(intent).toBeTruthy();
    const earning = await prisma.earning.findFirst({ where: { creatorId: author.id } });
    expect(earning).toBeTruthy();
    console.log(
      `recorded: tx ${intent.providerRef}, creator earns ${earning.netMinor} ${earning.currency} minor units (gross ${earning.grossMinor})`,
    );
  }, 180_000);
});
