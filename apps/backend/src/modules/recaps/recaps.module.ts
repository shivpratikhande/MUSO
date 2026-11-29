import { Module } from '@nestjs/common';
import { PaymentsModule } from '../payments/payments.module.js';
import { ElevenLabsService } from './elevenlabs.service.js';
import { RecapsController } from './recaps.controller.js';
import { RecapsService } from './recaps.service.js';

@Module({
  // PaymentsModule exports RewardStandings (live estimates for pools that are still running).
  imports: [PaymentsModule],
  controllers: [RecapsController],
  providers: [RecapsService, ElevenLabsService],
})
export class RecapsModule {}
