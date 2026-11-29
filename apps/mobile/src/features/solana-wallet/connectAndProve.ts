import type { MySolanaWallet } from '@muso/shared';
import { api } from '@/services/api';
import { authorizeAndSign } from './mwa';

export { MWA_SUPPORTED } from './mwa';

/**
 * "Connect your Seeker wallet to get paid":
 * 1. the server issues a one-time challenge (nonce + account + time, stored hashed, short expiry),
 * 2. the Mobile Wallet Adapter wallet authorizes MUSO on devnet and signs that exact text,
 * 3. the server verifies the ed25519 signature and saves the address as the payout wallet.
 */
export async function connectAndProve(): Promise<MySolanaWallet> {
  const challenge = await api.solanaWallet.challenge();
  const { address, signature } = await authorizeAndSign(challenge.message);
  return api.solanaWallet.link({ address, signature, message: challenge.message });
}
