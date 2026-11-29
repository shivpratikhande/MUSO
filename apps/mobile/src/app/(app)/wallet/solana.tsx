import { ScrollView } from 'react-native';
import { AppText } from '@/components/ui';
import { SolanaWalletCard } from '@/features/solana-wallet/SolanaWalletCard';
import { useTheme } from '@/theme';

/** "Connect your Seeker wallet to get paid": the creator's verified Solana payout wallet. */
export default function SolanaWalletScreen() {
  const t = useTheme();
  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: t.c.background }}
      contentContainerStyle={{ padding: t.space.xl, gap: t.space.lg, paddingBottom: 80 }}
    >
      <SolanaWalletCard />
      <AppText variant="caption" tone="muted">
        Your wallet signs a one-time message from MUSO to prove it’s yours. Signing a message never
        moves funds and costs nothing. When a Solana reward pool pays out, MUSO relays your claim
        and the USDC lands in this wallet.
      </AppText>
    </ScrollView>
  );
}
