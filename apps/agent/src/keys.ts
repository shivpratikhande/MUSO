import { PrivateKey } from '@hiero-ledger/sdk';
import { getBase58Encoder } from '@solana/kit';

/**
 * Parses a Hedera private key explicitly by type. A raw 32-byte hex key is ambiguous
 * (ECDSA secp256k1 vs ED25519), so we never guess: HEDERA_KEY_TYPE decides (portal
 * accounts are ECDSA). DER-encoded keys carry their type and parse either way.
 */
export function parseHederaKey(
  raw: string,
  type = process.env['HEDERA_KEY_TYPE'] ?? 'ecdsa',
): PrivateKey {
  const key = raw.trim().replace(/^0x/i, '');
  if (type.toLowerCase() === 'ed25519') return PrivateKey.fromStringED25519(key);
  return PrivateKey.fromStringECDSA(key);
}

/**
 * Parses a Solana secret key: a base58 string (Phantom / Solflare export) or the JSON byte
 * array written by `solana-keygen`. Returns the 64-byte secret (32-byte seed + public key).
 */
export function parseSolanaSecret(raw: string): Uint8Array {
  const v = raw.trim();
  const bytes = v.startsWith('[')
    ? Uint8Array.from(JSON.parse(v) as number[])
    : Uint8Array.from(getBase58Encoder().encode(v));
  if (bytes.length !== 64) throw new Error('SOLANA_PRIVATE_KEY must decode to 64 bytes');
  return bytes;
}
