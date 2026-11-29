import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import {
  LinkSolanaWalletSchema,
  type LinkSolanaWalletInput,
  type MySolanaWallet,
  type SolanaWalletChallenge,
} from '@muso/shared';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe.js';
import type { RequestUser } from '../auth/auth.types.js';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { SolanaWalletService } from './solana-wallet.service.js';

@ApiTags('solana-wallet')
@ApiBearerAuth()
@Controller('me/solana-wallet')
export class SolanaWalletController {
  constructor(private readonly solana: SolanaWalletService) {}

  @Get()
  wallet(@CurrentUser() u: RequestUser): Promise<MySolanaWallet> {
    return this.solana.wallet(u.id);
  }

  /** A one-time message (nonce + account + time) for the wallet to sign. */
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('challenge')
  @HttpCode(HttpStatus.OK)
  challenge(@CurrentUser() u: RequestUser): Promise<SolanaWalletChallenge> {
    return this.solana.challenge(u.id);
  }

  /** Verifies the ed25519 signature over the challenge and saves the payout address. */
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post()
  @HttpCode(HttpStatus.OK)
  link(
    @CurrentUser() u: RequestUser,
    @Body(new ZodValidationPipe(LinkSolanaWalletSchema)) body: LinkSolanaWalletInput,
  ): Promise<MySolanaWallet> {
    return this.solana.link(u.id, body);
  }

  @Delete()
  @HttpCode(HttpStatus.NO_CONTENT)
  unlink(@CurrentUser() u: RequestUser): Promise<void> {
    return this.solana.unlink(u.id);
  }
}
