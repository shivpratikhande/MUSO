import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { BadRequestException, ConflictException } from '@nestjs/common';
import { SOLANA_CHALLENGE_TTL_MS, base58Encode } from '@muso/shared';
import type { PrismaService } from '../../database/prisma.service.js';
import { solanaPublicKeyBytes, verifySolanaSignature } from './solana-signature.js';
import { SolanaWalletService } from './solana-wallet.service.js';

/** A real ed25519 keypair, with its public key as a base58 Solana address. */
function keypair() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const x = publicKey.export({ format: 'jwk' }).x!;
  const address = base58Encode(Buffer.from(x, 'base64url'));
  return { address, privateKey };
}
const signB58 = (privateKey: KeyObject, message: string) =>
  base58Encode(sign(null, Buffer.from(message, 'utf8'), privateKey));

describe('verifySolanaSignature', () => {
  const { address, privateKey } = keypair();
  const msg = 'MUSO: verify this Solana wallet\nNonce: abc';
  const sig = sign(null, Buffer.from(msg), privateKey);

  it('accepts a valid signature from the address owner', () => {
    expect(solanaPublicKeyBytes(address)?.length).toBe(32);
    expect(verifySolanaSignature(address, msg, sig)).toBe(true);
    expect(verifySolanaSignature(address, new TextEncoder().encode(msg), sig)).toBe(true);
  });

  it('rejects a different message', () => {
    expect(verifySolanaSignature(address, `${msg}!`, sig)).toBe(false);
  });

  it('rejects a different key', () => {
    expect(verifySolanaSignature(keypair().address, msg, sig)).toBe(false);
  });

  it('rejects tampered or malformed signatures and addresses', () => {
    const bad = Buffer.from(sig);
    bad[10]! ^= 1;
    expect(verifySolanaSignature(address, msg, bad)).toBe(false);
    expect(verifySolanaSignature(address, msg, sig.subarray(0, 63))).toBe(false);
    expect(verifySolanaSignature('not-an-address', msg, sig)).toBe(false);
    expect(verifySolanaSignature('0x52908400098527886E0F7030069857D2E4169EE7', msg, sig)).toBe(
      false,
    );
    expect(solanaPublicKeyBytes(base58Encode(new Uint8Array(31).fill(7)))).toBeNull();
  });
});

// ─────────── Service, against an in-memory stand-in for the two tables it touches ───────────

interface Code {
  id: string;
  userId: string;
  purpose: string;
  codeHash: string;
  attempts: number;
  expiresAt: Date;
  consumedAt: Date | null;
  createdAt: Date;
}
interface UserRow {
  id: string;
  solanaPayoutAddress: string | null;
  solanaPayoutVerifiedAt: Date | null;
}

function fakePrisma() {
  const codes: Code[] = [];
  const users = new Map<string, UserRow>();
  let seq = 0;
  const matches = (c: Code, w: Partial<Code>) =>
    Object.entries(w).every(([k, v]) => (c as unknown as Record<string, unknown>)[k] === v);
  const prisma = {
    authCode: {
      updateMany: async ({ where, data }: { where: Partial<Code>; data: Partial<Code> }) => {
        const hit = codes.filter((c) => matches(c, where));
        hit.forEach((c) => Object.assign(c, data));
        return { count: hit.length };
      },
      create: async ({
        data,
      }: {
        data: Omit<Code, 'id' | 'attempts' | 'consumedAt' | 'createdAt'>;
      }) => {
        const c: Code = {
          ...data,
          id: String(++seq),
          attempts: 0,
          consumedAt: null,
          createdAt: new Date(Date.now() + seq),
        };
        codes.push(c);
        return c;
      },
      findFirst: async ({ where }: { where: Partial<Code> }) =>
        codes
          .filter((c) => matches(c, where))
          .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0] ?? null,
      update: async ({
        where,
        data,
      }: {
        where: { id: string };
        data: { attempts: { increment: number } };
      }) => {
        const c = codes.find((x) => x.id === where.id)!;
        c.attempts += data.attempts.increment;
        return c;
      },
    },
    user: {
      findUniqueOrThrow: async ({ where }: { where: { id: string } }) => users.get(where.id)!,
      update: async ({ where, data }: { where: { id: string }; data: Partial<UserRow> }) => {
        if (
          data.solanaPayoutAddress &&
          [...users.values()].some(
            (u) => u.id !== where.id && u.solanaPayoutAddress === data.solanaPayoutAddress,
          )
        )
          throw Object.assign(new Error('unique'), { code: 'P2002' });
        const u = users.get(where.id)!;
        Object.assign(u, data);
        return u;
      },
    },
    $transaction: async (ops: Promise<unknown>[]) => Promise.all(ops),
  };
  for (const id of ['user-a', 'user-b'])
    users.set(id, { id, solanaPayoutAddress: null, solanaPayoutVerifiedAt: null });
  return { prisma: prisma as unknown as PrismaService, codes, users };
}

describe('SolanaWalletService', () => {
  const setup = () => {
    const db = fakePrisma();
    return { ...db, svc: new SolanaWalletService(db.prisma) };
  };

  it('issues a challenge bound to the user and stores only its hash', async () => {
    const { svc, codes } = setup();
    const ch = await svc.challenge('user-a');
    expect(ch.message).toContain('Account: user-a');
    expect(ch.message).toContain(`Nonce: ${ch.nonce}`);
    expect(codes).toHaveLength(1);
    expect(codes[0]!.codeHash).not.toContain(ch.nonce);
    expect(codes[0]!.purpose).toBe('SOLANA_WALLET_LINK');
    expect(new Date(ch.expiresAt).getTime() - new Date(ch.issuedAt).getTime()).toBe(
      SOLANA_CHALLENGE_TTL_MS,
    );
  });

  it('links the wallet for a valid signature over the issued challenge', async () => {
    const { svc, users } = setup();
    const { address, privateKey } = keypair();
    const ch = await svc.challenge('user-a');
    const w = await svc.link('user-a', {
      address,
      message: ch.message,
      signature: signB58(privateKey, ch.message),
    });
    expect(w.address).toBe(address);
    expect(w.verifiedAt).not.toBeNull();
    expect(w.explorerUrl).toBe(`https://explorer.solana.com/address/${address}?cluster=devnet`);
    expect(users.get('user-a')!.solanaPayoutAddress).toBe(address);
  });

  it('rejects a signature over a different message', async () => {
    const { svc, users } = setup();
    const { address, privateKey } = keypair();
    const ch = await svc.challenge('user-a');
    await expect(
      svc.link('user-a', {
        address,
        message: ch.message,
        signature: signB58(privateKey, `${ch.message} `),
      }),
    ).rejects.toThrow('The signature does not match this wallet');
    expect(users.get('user-a')!.solanaPayoutAddress).toBeNull();
  });

  it('rejects a message that is not the issued challenge, even if correctly signed', async () => {
    const { svc } = setup();
    const { address, privateKey } = keypair();
    await svc.challenge('user-a');
    const forged = 'MUSO: verify this Solana wallet to receive USDC rewards.\n\nNonce: mine';
    await expect(
      svc.link('user-a', { address, message: forged, signature: signB58(privateKey, forged) }),
    ).rejects.toThrow('does not match the signature request');
  });

  it('rejects a signature from a different key', async () => {
    const { svc } = setup();
    const owner = keypair();
    const attacker = keypair();
    const ch = await svc.challenge('user-a');
    await expect(
      svc.link('user-a', {
        address: owner.address,
        message: ch.message,
        signature: signB58(attacker.privateKey, ch.message),
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it("rejects another user's challenge (bound to the account)", async () => {
    const { svc } = setup();
    const { address, privateKey } = keypair();
    const chA = await svc.challenge('user-a');
    await svc.challenge('user-b');
    await expect(
      svc.link('user-b', {
        address,
        message: chA.message,
        signature: signB58(privateKey, chA.message),
      }),
    ).rejects.toThrow('does not match the signature request');
  });

  it('rejects an expired challenge', async () => {
    const { svc } = setup();
    const { address, privateKey } = keypair();
    const issued = new Date(Date.now() - SOLANA_CHALLENGE_TTL_MS - 1000);
    const ch = await svc.challenge('user-a', issued);
    await expect(
      svc.link('user-a', {
        address,
        message: ch.message,
        signature: signB58(privateKey, ch.message),
      }),
    ).rejects.toThrow('expired');
  });

  it('rejects a replayed challenge', async () => {
    const { svc } = setup();
    const { address, privateKey } = keypair();
    const ch = await svc.challenge('user-a');
    const input = { address, message: ch.message, signature: signB58(privateKey, ch.message) };
    await svc.link('user-a', input);
    await expect(svc.link('user-a', input)).rejects.toThrow('No active signature request');
  });

  it('a new challenge invalidates the previous one', async () => {
    const { svc } = setup();
    const { address, privateKey } = keypair();
    const first = await svc.challenge('user-a');
    await svc.challenge('user-a');
    await expect(
      svc.link('user-a', {
        address,
        message: first.message,
        signature: signB58(privateKey, first.message),
      }),
    ).rejects.toThrow('does not match the signature request');
  });

  it('burns a challenge after too many bad attempts', async () => {
    const { svc } = setup();
    const { address, privateKey } = keypair();
    const ch = await svc.challenge('user-a');
    const wrong = { address, message: ch.message, signature: signB58(privateKey, 'nope') };
    for (let i = 0; i < 5; i++) await expect(svc.link('user-a', wrong)).rejects.toThrow();
    await expect(
      svc.link('user-a', {
        address,
        message: ch.message,
        signature: signB58(privateKey, ch.message),
      }),
    ).rejects.toThrow('No active signature request');
  });

  it('refuses an address already linked to another account, and unlinks', async () => {
    const { svc, users } = setup();
    const { address, privateKey } = keypair();
    const a = await svc.challenge('user-a');
    await svc.link('user-a', {
      address,
      message: a.message,
      signature: signB58(privateKey, a.message),
    });
    const b = await svc.challenge('user-b');
    await expect(
      svc.link('user-b', {
        address,
        message: b.message,
        signature: signB58(privateKey, b.message),
      }),
    ).rejects.toBeInstanceOf(ConflictException);

    await svc.unlink('user-a');
    expect(users.get('user-a')!.solanaPayoutAddress).toBeNull();
    expect((await svc.wallet('user-a')).explorerUrl).toBeNull();
  });
});
