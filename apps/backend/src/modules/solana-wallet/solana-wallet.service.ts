import { randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  SOLANA_CHAIN,
  SOLANA_CHALLENGE_TTL_MS,
  base58Decode,
  solanaChallengeMessage,
  solanaExplorerUrl,
  type LinkSolanaWalletInput,
  type MySolanaWallet,
  type SolanaWalletChallenge,
} from '@muso/shared';
import { badRequest, conflict, isUniqueViolation } from '../../common/errors.js';
import { PrismaService } from '../../database/prisma.service.js';
import { safeEqualHex, sha256 } from '../auth/crypto.util.js';
import { verifySolanaSignature } from './solana-signature.js';

const PURPOSE = 'SOLANA_WALLET_LINK' as const;
/** Wrong signatures or messages allowed against one challenge before it is burned. */
const MAX_ATTEMPTS = 5;

/**
 * Solana payout wallet for a creator. The creator signs a one-time challenge with a Mobile Wallet
 * Adapter wallet (Seeker, Saga, Phantom, Solflare…); the server checks the ed25519 signature.
 * Challenges reuse the AuthCode table: stored as a SHA-256 hash bound to the user, short expiry,
 * single use, and a new challenge invalidates the previous one.
 */
@Injectable()
export class SolanaWalletService {
  constructor(private readonly prisma: PrismaService) {}

  async wallet(userId: string): Promise<MySolanaWallet> {
    const u = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { solanaPayoutAddress: true, solanaPayoutVerifiedAt: true },
    });
    return {
      address: u.solanaPayoutAddress,
      verifiedAt: u.solanaPayoutVerifiedAt?.toISOString() ?? null,
      chain: SOLANA_CHAIN,
      explorerUrl: u.solanaPayoutAddress ? solanaExplorerUrl(u.solanaPayoutAddress) : null,
    };
  }

  async challenge(userId: string, now = new Date()): Promise<SolanaWalletChallenge> {
    const nonce = randomBytes(18).toString('base64url');
    const issuedAt = now.toISOString();
    const expiresAt = new Date(now.getTime() + SOLANA_CHALLENGE_TTL_MS);
    const message = solanaChallengeMessage({ userId, nonce, issuedAt });
    await this.prisma.$transaction([
      this.prisma.authCode.updateMany({
        where: { userId, purpose: PURPOSE, consumedAt: null },
        data: { consumedAt: now },
      }),
      this.prisma.authCode.create({
        data: { userId, purpose: PURPOSE, codeHash: this.hash(userId, message), expiresAt },
      }),
    ]);
    return { message, nonce, issuedAt, expiresAt: expiresAt.toISOString() };
  }

  async link(
    userId: string,
    input: LinkSolanaWalletInput,
    now = new Date(),
  ): Promise<MySolanaWallet> {
    const record = await this.prisma.authCode.findFirst({
      where: { userId, purpose: PURPOSE, consumedAt: null },
      orderBy: { createdAt: 'desc' },
    });
    if (!record || record.attempts >= MAX_ATTEMPTS)
      throw badRequest('No active signature request. Please start again.');
    if (record.expiresAt.getTime() <= now.getTime())
      throw badRequest('That signature request expired. Please start again.');

    const fail = async (message: string) => {
      await this.prisma.authCode.update({
        where: { id: record.id },
        data: { attempts: { increment: 1 } },
      });
      return badRequest(message);
    };

    // The hash covers the user id and the exact text, so the message must be this user's challenge.
    if (!safeEqualHex(record.codeHash, this.hash(userId, input.message)))
      throw await fail('That message does not match the signature request');

    const signature = base58Decode(input.signature);
    if (!signature || !verifySolanaSignature(input.address, input.message, signature))
      throw await fail('The signature does not match this wallet');

    // Single use: only one request can claim the challenge.
    const claimed = await this.prisma.authCode.updateMany({
      where: { id: record.id, consumedAt: null },
      data: { consumedAt: now },
    });
    if (claimed.count !== 1) throw badRequest('That signature request was already used');

    try {
      await this.prisma.user.update({
        where: { id: userId },
        data: { solanaPayoutAddress: input.address, solanaPayoutVerifiedAt: now },
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw conflict('This wallet is linked to another MUSO account');
      throw err;
    }
    return this.wallet(userId);
  }

  async unlink(userId: string): Promise<void> {
    await this.prisma.user.update({
      where: { id: userId },
      data: { solanaPayoutAddress: null, solanaPayoutVerifiedAt: null },
    });
  }

  private hash(userId: string, message: string): string {
    return sha256(`${userId}:${message}`);
  }
}
