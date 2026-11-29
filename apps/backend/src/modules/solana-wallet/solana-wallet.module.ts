import { Module } from '@nestjs/common';
import { SolanaWalletController } from './solana-wallet.controller.js';
import { SolanaWalletService } from './solana-wallet.service.js';

@Module({
  controllers: [SolanaWalletController],
  providers: [SolanaWalletService],
  exports: [SolanaWalletService],
})
export class SolanaWalletModule {}
