import { createKeyPairSignerFromBytes, getBase58Decoder } from '@solana/kit';
import { generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { parseSolanaSecret } from './keys.js';

/** A real ed25519 keypair as Solana's 64-byte secret (seed + public key). */
function solanaSecret(): Uint8Array {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const seed = Buffer.from(privateKey.export({ format: 'jwk' }).d!, 'base64url');
  const pub = Buffer.from(publicKey.export({ format: 'jwk' }).x!, 'base64url');
  return Uint8Array.from([...seed, ...pub]);
}

describe('parseSolanaSecret', () => {
  it('reads base58 and solana-keygen JSON to the same signer', async () => {
    const secret = solanaSecret();
    const fromB58 = parseSolanaSecret(getBase58Decoder().decode(secret));
    const fromJson = parseSolanaSecret(JSON.stringify([...secret]));
    expect(fromB58).toEqual(secret);
    expect(fromJson).toEqual(secret);
    const signer = await createKeyPairSignerFromBytes(fromB58);
    expect(signer.address).toBe(getBase58Decoder().decode(secret.slice(32)));
  });

  it('rejects keys of the wrong length', () => {
    expect(() => parseSolanaSecret('[1,2,3]')).toThrow(/64 bytes/);
  });
});
