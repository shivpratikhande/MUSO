import { z } from 'zod';

/**
 * Solana payout wallet (Solana Mobile / Seeker). A creator proves they own a Solana address by
 * signing a one-time, server-issued message with a Mobile Wallet Adapter wallet. Reward pools on
 * Solana (packages/solana-rewards) then pay that address.
 */

const B58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const B58_INDEX: Record<string, number> = Object.fromEntries(
  [...B58_ALPHABET].map((c, i) => [c, i]),
);

/** Decodes base58 (Bitcoin alphabet, as used by Solana). Returns null for invalid input. */
export function base58Decode(s: string): Uint8Array | null {
  if (typeof s !== 'string' || s.length === 0) return null;
  const bytes: number[] = [];
  for (const ch of s) {
    const v = B58_INDEX[ch];
    if (v === undefined) return null;
    let carry = v;
    for (let i = 0; i < bytes.length; i++) {
      carry += bytes[i]! * 58;
      bytes[i] = carry & 0xff;
      carry >>= 8;
    }
    while (carry > 0) {
      bytes.push(carry & 0xff);
      carry >>= 8;
    }
  }
  // Each leading '1' is a leading zero byte.
  let zeros = 0;
  while (zeros < s.length && s[zeros] === '1') zeros++;
  const out = new Uint8Array(zeros + bytes.length);
  for (let i = 0; i < bytes.length; i++) out[zeros + i] = bytes[bytes.length - 1 - i]!;
  return out;
}

/** Encodes bytes as base58 (Bitcoin alphabet, as used by Solana). */
export function base58Encode(bytes: Uint8Array): string {
  const digits: number[] = [];
  for (const byte of bytes) {
    let carry = byte;
    for (let i = 0; i < digits.length; i++) {
      carry += digits[i]! << 8;
      digits[i] = carry % 58;
      carry = (carry / 58) | 0;
    }
    while (carry > 0) {
      digits.push(carry % 58);
      carry = (carry / 58) | 0;
    }
  }
  let out = '';
  for (let i = 0; i < bytes.length && bytes[i] === 0; i++) out += '1';
  for (let i = digits.length - 1; i >= 0; i--) out += B58_ALPHABET[digits[i]!];
  return out;
}

/** True if `s` is a base58 string that decodes to exactly 32 bytes (a Solana public key). */
export function isSolanaAddress(s: string): boolean {
  if (typeof s !== 'string' || s.length < 32 || s.length > 44) return false;
  return base58Decode(s)?.length === 32;
}

export const SolanaAddressSchema = z
  .string()
  .trim()
  .refine(isSolanaAddress, 'Enter a valid Solana address');

/** A base58 ed25519 signature (64 bytes). */
export const SolanaSignatureSchema = z
  .string()
  .trim()
  .refine((s) => s.length <= 100 && base58Decode(s)?.length === 64, 'Invalid signature');

/** How long a Solana wallet challenge stays valid. */
export const SOLANA_CHALLENGE_TTL_MS = 10 * 60_000;

/** First line of every challenge; wallets show it to the user before they sign. */
export const SOLANA_CHALLENGE_HEADER = 'MUSO: verify this Solana wallet to receive USDC rewards.';

/**
 * The exact text the creator signs. It names the MUSO account, so a signature can't be reused for
 * another account, and carries a one-time nonce the server stores (hashed) with a short expiry.
 */
export function solanaChallengeMessage(p: {
  userId: string;
  nonce: string;
  issuedAt: string;
}): string {
  return [
    SOLANA_CHALLENGE_HEADER,
    '',
    `Account: ${p.userId}`,
    `Nonce: ${p.nonce}`,
    `Issued: ${p.issuedAt}`,
    'Chain: solana:devnet',
  ].join('\n');
}

export interface SolanaWalletChallenge {
  /** UTF-8 text to sign, byte for byte. */
  message: string;
  nonce: string;
  issuedAt: string;
  expiresAt: string;
}

export const LinkSolanaWalletSchema = z.object({
  address: SolanaAddressSchema,
  /** base58 ed25519 signature over the UTF-8 bytes of `message`. */
  signature: SolanaSignatureSchema,
  message: z.string().min(1).max(1000),
});
export type LinkSolanaWalletInput = z.infer<typeof LinkSolanaWalletSchema>;

export interface MySolanaWallet {
  /** base58 Solana address, or null when none is verified. */
  address: string | null;
  verifiedAt: string | null;
  /** e.g. `solana:devnet` */
  chain: string;
  /** Devnet explorer link for the address, when one is set. */
  explorerUrl: string | null;
}

export const SOLANA_CHAIN = 'solana:devnet';

export const solanaExplorerUrl = (address: string): string =>
  `https://explorer.solana.com/address/${address}?cluster=devnet`;
