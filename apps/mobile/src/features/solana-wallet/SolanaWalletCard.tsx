import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Alert, Linking, View } from 'react-native';
import { AppText, Button, Card, FormError } from '@/components/ui';
import { api, errorMessage } from '@/services/api';
import { useTheme } from '@/theme';
import { MWA_SUPPORTED, connectAndProve } from './connectAndProve';

const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;
const KEY = ['solana-wallet'];

/**
 * Creator's Solana payout wallet ("Connect your Seeker wallet to get paid"). Verified with a
 * Mobile Wallet Adapter signature; Solana reward pools pay this address (MUSO relays the claim,
 * so no SOL is needed).
 */
export function SolanaWalletCard() {
  const t = useTheme();
  const qc = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const q = useQuery({ queryKey: KEY, queryFn: () => api.solanaWallet.get() });
  const connect = useMutation({
    mutationFn: connectAndProve,
    onSuccess: (w) => qc.setQueryData(KEY, w),
    onError: (e) => setError(errorMessage(e)),
  });
  const disconnect = useMutation({
    mutationFn: () => api.solanaWallet.unlink(),
    onSuccess: () => void qc.invalidateQueries({ queryKey: KEY }),
    onError: (e) => setError(errorMessage(e)),
  });
  const address = q.data?.address ?? null;
  const explorerUrl = q.data?.explorerUrl ?? null;

  return (
    <Card>
      <AppText variant="label" tone="muted">
        USDC payout wallet · Solana devnet
      </AppText>
      {address ? (
        <View style={{ gap: t.space.xs }}>
          <AppText variant="bodyStrong" selectable accessibilityLabel={`Solana wallet ${address}`}>
            {short(address)}
          </AppText>
          <AppText variant="caption" tone="muted" selectable>
            {address}
          </AppText>
          <AppText variant="caption" tone="muted">
            Verified
            {q.data?.verifiedAt ? ` ${new Date(q.data.verifiedAt).toLocaleDateString()}` : ''}.
            Solana reward pools pay this wallet; MUSO covers the network fees.
          </AppText>
        </View>
      ) : (
        <AppText variant="caption">
          Connect your Seeker wallet to get paid. Reward pools on Solana send USDC straight to your
          wallet, and MUSO pays the fees, so you don’t need any SOL.
        </AppText>
      )}
      {!MWA_SUPPORTED ? (
        <AppText variant="caption" tone="muted">
          Solana Mobile wallets are Android-only. Connect from an Android phone (Seeker, Saga, or
          any phone with Phantom or Solflare); the verified wallet then shows here too.
        </AppText>
      ) : null}
      <FormError message={error} />
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: t.space.sm }}>
        {MWA_SUPPORTED ? (
          <Button
            variant={address ? 'secondary' : 'primary'}
            label={address ? 'Change wallet' : 'Connect Solana wallet'}
            loading={connect.isPending}
            onPress={() => {
              setError(null);
              connect.mutate();
            }}
          />
        ) : null}
        {explorerUrl ? (
          <Button
            variant="ghost"
            label="View on explorer"
            onPress={() => void Linking.openURL(explorerUrl)}
          />
        ) : null}
        {address ? (
          <Button
            variant="ghost"
            label="Disconnect"
            loading={disconnect.isPending}
            onPress={() =>
              Alert.alert(
                'Disconnect this wallet?',
                'Rewards already claimed stay in it. New Solana rewards wait until you connect a wallet again.',
                [
                  { text: 'Keep' },
                  {
                    text: 'Disconnect',
                    style: 'destructive',
                    onPress: () => {
                      setError(null);
                      disconnect.mutate();
                    },
                  },
                ],
              )
            }
          />
        ) : null}
      </View>
    </Card>
  );
}
