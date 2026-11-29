import { describe, expect, it } from 'vitest';
import { EnvSchema } from '../../config/env.js';
import { explorerUrl, providerFor, solanaExplorerUrl, usdToTokenUnits } from './x402.service.js';

const DEVNET = 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1';
const MAINNET = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp';

describe('x402 on Solana', () => {
  it('converts USD prices to exact token units', () => {
    expect(usdToTokenUnits('0.59', 6)).toBe('590000');
    expect(usdToTokenUnits('$1.50', 6)).toBe('1500000');
    expect(usdToTokenUnits(2, 6)).toBe('2000000');
    expect(usdToTokenUnits('0.01', 2)).toBe('1');
    expect(usdToTokenUnits('0.123456789', 6)).toBe('123456'); // truncates beyond the mint's precision
  });

  it('links settlements to the right explorer', () => {
    expect(solanaExplorerUrl(DEVNET, 'sig')).toBe(
      'https://explorer.solana.com/tx/sig?cluster=devnet',
    );
    expect(solanaExplorerUrl(MAINNET, 'sig')).toBe('https://explorer.solana.com/tx/sig');
    expect(explorerUrl('hedera:testnet', '0.0.5555@1762400000.000000001')).toBe(
      'https://hashscan.io/testnet/transaction/0.0.5555-1762400000-000000001',
    );
  });

  it('keeps Hedera ledger ids stable and gives Solana its own', () => {
    expect(providerFor('hedera:testnet')).toBe('hedera-x402');
    expect(providerFor(DEVNET)).toBe('solana-x402');
  });

  it('accepts Solana networks and treasury addresses in env', () => {
    const ok = EnvSchema.pick({
      X402_NETWORK: true,
      X402_PAY_TO: true,
      X402_SOLANA_ASSET: true,
    }).safeParse({
      X402_NETWORK: DEVNET,
      X402_PAY_TO: '5hYSSqJe1maV8VQxP2noL9S8w74Q59bYXEb22kMwstQK',
      X402_SOLANA_ASSET: '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU',
    });
    expect(ok.success).toBe(true);
    const bad = EnvSchema.pick({ X402_PAY_TO: true }).safeParse({ X402_PAY_TO: 'not-a-wallet!' });
    expect(bad.success).toBe(false);
  });
});
