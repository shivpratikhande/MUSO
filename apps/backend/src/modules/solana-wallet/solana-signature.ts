import { createPublicKey, verify } from 'node:crypto';
import { base58Decode } from '@muso/shared';

/** Decodes a base58 Solana address to its raw 32-byte ed25519 public key, or null. */
export function solanaPublicKeyBytes(address: string): Uint8Array | null {
  const bytes = base58Decode(address);
  return bytes && bytes.length === 32 ? bytes : null;
}

/**
 * Verifies an ed25519 signature made by a Solana wallet (`signMessages` / `signMessage`) over the
 * UTF-8 bytes of `message`. Uses Node's built-in Ed25519 support with a JWK built from the raw
 * 32-byte public key, so no extra dependency is needed. Never throws.
 */
export function verifySolanaSignature(
  address: string,
  message: string | Uint8Array,
  signature: Uint8Array,
): boolean {
  const pub = solanaPublicKeyBytes(address);
  if (!pub || signature.length !== 64) return false;
  try {
    const key = createPublicKey({
      key: { kty: 'OKP', crv: 'Ed25519', x: Buffer.from(pub).toString('base64url') },
      format: 'jwk',
    });
    const data = typeof message === 'string' ? Buffer.from(message, 'utf8') : Buffer.from(message);
    return verify(null, data, key, Buffer.from(signature));
  } catch {
    return false;
  }
}
