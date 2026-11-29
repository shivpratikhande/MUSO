/**
 * Mobile Wallet Adapter is Android-only. This file is what iOS and web bundle (Metro picks
 * `mwa.android.ts` on Android), so the native module is never loaded where it doesn't exist.
 */

export interface SignedProof {
  /** base58 Solana address of the account the wallet authorized. */
  address: string;
  /** base58 ed25519 signature (64 bytes) over the UTF-8 bytes of the message. */
  signature: string;
}

export const MWA_SUPPORTED = false;

export function authorizeAndSign(_message: string): Promise<SignedProof> {
  return Promise.reject(
    new Error('Solana Mobile wallets are Android-only. Connect from an Android phone.'),
  );
}
