import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  LinkSolanaWalletSchema,
  SolanaAddressSchema,
  base58Decode,
  base58Encode,
  isSolanaAddress,
  solanaChallengeMessage,
} from './solana.js';

const bytes = (s: string) => new TextEncoder().encode(s);

describe('base58', () => {
  it('matches known vectors', () => {
    expect(base58Encode(bytes('Hello World'))).toBe('JxF12TrwUP45BMd');
    expect(base58Encode(new Uint8Array([0, 0, 1]))).toBe('112');
    expect(base58Encode(new Uint8Array(32))).toBe('11111111111111111111111111111111');
    expect(base58Encode(new Uint8Array())).toBe('');
    expect(Array.from(base58Decode('112')!)).toEqual([0, 0, 1]);
    expect(new TextDecoder().decode(base58Decode('JxF12TrwUP45BMd')!)).toBe('Hello World');
  });

  it('round-trips random bytes, including leading zeros', () => {
    for (let i = 0; i < 200; i++) {
      const b = randomBytes(1 + (i % 64));
      if (i % 5 === 0) b[0] = 0;
      expect(Buffer.from(base58Decode(base58Encode(b))!).equals(b)).toBe(true);
    }
  });

  it('rejects characters outside the alphabet and empty input', () => {
    for (const bad of ['0', 'O', 'I', 'l', '+', ' ']) expect(base58Decode(`abc${bad}`)).toBeNull();
    expect(base58Decode('')).toBeNull();
  });
});

describe('Solana address validation', () => {
  it('accepts real 32-byte addresses', () => {
    expect(isSolanaAddress('11111111111111111111111111111111')).toBe(true); // System program
    expect(isSolanaAddress('4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU')).toBe(true); // devnet USDC
    expect(isSolanaAddress('FuU8xZTMkDz5goYKP6wBRD31be4ArVPm7xkVnFsSzuJT')).toBe(true); // rewards program
    for (let i = 0; i < 50; i++) expect(isSolanaAddress(base58Encode(randomBytes(32)))).toBe(true);
  });

  it('rejects wrong lengths, bad characters and EVM addresses', () => {
    const b31 = randomBytes(31);
    b31[0] = 0xff;
    expect(isSolanaAddress(base58Encode(b31))).toBe(false);
    const b33 = randomBytes(33);
    b33[0] = 0xff;
    expect(isSolanaAddress(base58Encode(b33))).toBe(false);
    expect(isSolanaAddress('0x52908400098527886E0F7030069857D2E4169EE7')).toBe(false);
    expect(isSolanaAddress('4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncD0')).toBe(false); // '0'
    expect(isSolanaAddress('4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDUU')).toBe(false); // 45 chars
    expect(isSolanaAddress('')).toBe(false);
  });

  it('schema trims and validates', () => {
    expect(SolanaAddressSchema.parse('  11111111111111111111111111111111 ')).toBe(
      '11111111111111111111111111111111',
    );
    expect(SolanaAddressSchema.safeParse('nope').success).toBe(false);
  });

  it('link input requires a 64-byte base58 signature', () => {
    const address = base58Encode(randomBytes(32));
    const message = solanaChallengeMessage({ userId: 'u', nonce: 'n', issuedAt: 'now' });
    const sig64 = randomBytes(64);
    sig64[0] = 0xff;
    expect(
      LinkSolanaWalletSchema.safeParse({ address, message, signature: base58Encode(sig64) })
        .success,
    ).toBe(true);
    expect(
      LinkSolanaWalletSchema.safeParse({
        address,
        message,
        signature: base58Encode(randomBytes(32)),
      }).success,
    ).toBe(false);
  });
});
