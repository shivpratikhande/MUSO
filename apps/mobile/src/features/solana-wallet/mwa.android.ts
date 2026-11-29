// Polyfills @solana/web3.js needs on React Native. Order matters: these run before the dynamic
// import of the Mobile Wallet Adapter (which pulls in web3.js) below.
import 'react-native-get-random-values';
import { Buffer } from 'buffer';
import { base58Encode } from '@muso/shared';

const g = globalThis as unknown as { Buffer?: typeof Buffer };
if (typeof g.Buffer === 'undefined') g.Buffer = Buffer;

export interface SignedProof {
  /** base58 Solana address of the account the wallet authorized. */
  address: string;
  /** base58 ed25519 signature (64 bytes) over the UTF-8 bytes of the message. */
  signature: string;
}

export const MWA_SUPPORTED = true;

/** How MUSO appears in the wallet's "Connect" and "Sign message" sheets. */
const IDENTITY = {
  name: 'MUSO',
  uri: process.env.EXPO_PUBLIC_SOLANA_IDENTITY_URI ?? 'https://musofans.vercel.app',
  icon: 'favicon.svg', // relative to `uri`
};
const CHAIN = 'solana:devnet';
const SIGNATURE_LENGTH = 64;

function friendly(e: unknown): Error {
  const code = (e as { code?: string | number } | null)?.code;
  const msg = e instanceof Error ? e.message : String(e);
  if (code === 'ERROR_WALLET_NOT_FOUND')
    return new Error(
      'No Solana wallet found. Install a Mobile Wallet Adapter wallet (Seed Vault on Seeker, Phantom or Solflare) and try again.',
    );
  if (
    code === 'ERROR_SESSION_CLOSED' ||
    code === -1 ||
    code === -3 ||
    /declin|reject|cancel/i.test(msg)
  )
    return new Error('Wallet request cancelled.');
  if (/doesn't seem to be linked|TurboModuleRegistry|SolanaMobileWalletAdapter/i.test(msg))
    return new Error(
      'Solana Mobile Wallet Adapter needs a development build of MUSO (it is not in Expo Go).',
    );
  return e instanceof Error ? e : new Error(msg);
}

/**
 * Opens the user's Mobile Wallet Adapter wallet, authorizes MUSO on Solana devnet, and asks the
 * wallet to sign `message`. One wallet session, so the user sees one connect + one sign sheet.
 */
export async function authorizeAndSign(message: string): Promise<SignedProof> {
  let transact: typeof import('@solana-mobile/mobile-wallet-adapter-protocol-web3js').transact;
  try {
    ({ transact } = await import('@solana-mobile/mobile-wallet-adapter-protocol-web3js'));
  } catch (e) {
    throw friendly(e);
  }
  try {
    return await transact(async (wallet) => {
      const auth = await wallet.authorize({ chain: CHAIN, identity: IDENTITY });
      const account = auth.accounts[0];
      if (!account) throw new Error('The wallet did not share an account.');
      const addressB64 = account.address; // MWA returns addresses base64-encoded
      const [signed] = await wallet.signMessages({
        addresses: [addressB64],
        payloads: [new Uint8Array(Buffer.from(message, 'utf8'))],
      });
      if (!signed || signed.length < SIGNATURE_LENGTH)
        throw new Error('The wallet returned no signature.');
      // Wallets return the signed payload as message || signature; the signature is the tail.
      const signature = signed.slice(signed.length - SIGNATURE_LENGTH);
      return {
        address: base58Encode(new Uint8Array(Buffer.from(addressB64, 'base64'))),
        signature: base58Encode(signature),
      };
    });
  } catch (e) {
    throw friendly(e);
  }
}
