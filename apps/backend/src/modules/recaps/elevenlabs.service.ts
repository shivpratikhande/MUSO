import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../../config/env.js';
import { ElevenLabsClient } from './elevenlabs.client.js';

/**
 * Nest wrapper around the ElevenLabs client. `client` is null when ELEVENLABS_API_KEY is unset;
 * e2e tests replace this provider with a fake.
 */
@Injectable()
export class ElevenLabsService {
  readonly client: Pick<ElevenLabsClient, 'textToSpeech'> | null;

  constructor(config: ConfigService<Env, true>) {
    const apiKey = config.get('ELEVENLABS_API_KEY', { infer: true });
    this.client = apiKey
      ? new ElevenLabsClient({
          apiKey,
          voiceId: config.get('ELEVENLABS_VOICE_ID', { infer: true }),
          modelId: config.get('ELEVENLABS_MODEL_ID', { infer: true }),
        })
      : null;
  }
}
