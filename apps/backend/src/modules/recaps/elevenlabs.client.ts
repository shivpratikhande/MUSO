/**
 * Minimal ElevenLabs text-to-speech client (one endpoint, plain fetch, no SDK).
 *
 *   POST {baseUrl}/v1/text-to-speech/{voice_id}?output_format=mp3_44100_128
 *   xi-api-key: <key>
 *   { "text": "...", "model_id": "eleven_multilingual_v2", "voice_settings": { ... } }
 *
 * Returns the mp3 bytes. Errors become an `ElevenLabsError` with a user-safe message; the API key
 * never appears in a message or log line.
 */

export const ELEVENLABS_BASE_URL = 'https://api.elevenlabs.io';
/** 44.1 kHz, 128 kbps mp3: plays everywhere (expo-audio, browsers, share sheets). */
export const RECAP_OUTPUT_FORMAT = 'mp3_44100_128';
/** Recaps are ~1,000 characters; anything near the model limit means a bug upstream. */
export const MAX_TTS_CHARS = 5_000;

export interface ElevenLabsOptions {
  apiKey: string;
  voiceId: string;
  modelId: string;
  baseUrl?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export class ElevenLabsError extends Error {
  constructor(
    message: string,
    /** HTTP status from ElevenLabs, or null for network errors and timeouts. */
    readonly status: number | null,
    /** ElevenLabs' own error status string (e.g. "quota_exceeded"), when it sent one. */
    readonly code: string | null = null,
  ) {
    super(message);
    this.name = 'ElevenLabsError';
  }

  /** Worth retrying later (rate limit, ElevenLabs outage, network). */
  get retryable(): boolean {
    return this.status === null || this.status === 429 || this.status >= 500;
  }
}

export class ElevenLabsClient {
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  constructor(private readonly opts: ElevenLabsOptions) {
    if (!opts.apiKey) throw new Error('ElevenLabs API key is required');
    this.baseUrl = (opts.baseUrl ?? ELEVENLABS_BASE_URL).replace(/\/+$/, '');
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.timeoutMs = opts.timeoutMs ?? 60_000;
  }

  get voiceId(): string {
    return this.opts.voiceId;
  }

  get modelId(): string {
    return this.opts.modelId;
  }

  /** Synthesizes `text` and returns mp3 bytes. */
  async textToSpeech(text: string): Promise<Uint8Array> {
    const clean = text.trim();
    if (!clean) throw new ElevenLabsError('Nothing to say', null);
    if (clean.length > MAX_TTS_CHARS) throw new ElevenLabsError('The recap is too long', null);

    const url =
      `${this.baseUrl}/v1/text-to-speech/${encodeURIComponent(this.opts.voiceId)}` +
      `?output_format=${RECAP_OUTPUT_FORMAT}`;
    let res: Response;
    try {
      res = await this.fetchImpl(url, {
        method: 'POST',
        headers: {
          'xi-api-key': this.opts.apiKey,
          'Content-Type': 'application/json',
          Accept: 'audio/mpeg',
        },
        body: JSON.stringify({
          text: clean,
          model_id: this.opts.modelId,
          // A steady, warm narrator: fairly stable, close to the original voice, no exaggeration.
          voice_settings: {
            stability: 0.5,
            similarity_boost: 0.75,
            style: 0,
            use_speaker_boost: true,
          },
        }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      const timedOut = (err as Error)?.name === 'TimeoutError';
      throw new ElevenLabsError(
        timedOut ? 'ElevenLabs took too long to respond' : 'Couldn’t reach ElevenLabs',
        null,
      );
    }

    if (!res.ok) throw await this.toError(res);

    const type = res.headers.get('content-type') ?? '';
    if (type && !type.startsWith('audio/') && !type.startsWith('application/octet-stream')) {
      throw new ElevenLabsError('ElevenLabs returned something other than audio', res.status);
    }
    const audio = new Uint8Array(await res.arrayBuffer());
    if (audio.byteLength === 0)
      throw new ElevenLabsError('ElevenLabs returned no audio', res.status);
    return audio;
  }

  private async toError(res: Response): Promise<ElevenLabsError> {
    // Error bodies look like { detail: { status, message } }, { detail: "..." } or
    // { detail: [{ msg, ... }] } (request validation).
    let code: string | null = null;
    let detail: string | null = null;
    try {
      const body = (await res.json()) as { detail?: unknown };
      const d = body?.detail;
      if (typeof d === 'string') detail = d;
      else if (Array.isArray(d)) detail = d.map((x) => (x as { msg?: string })?.msg).join('; ');
      else if (d && typeof d === 'object') {
        const o = d as { status?: unknown; message?: unknown };
        code = typeof o.status === 'string' ? o.status : null;
        detail = typeof o.message === 'string' ? o.message : null;
      }
    } catch {
      // Not JSON; the status alone decides the message.
    }

    const s = res.status;
    let message: string;
    // Quota errors arrive as 401s, so check the code before the status.
    if (code === 'quota_exceeded') message = 'The ElevenLabs character quota is used up';
    else if (s === 401 || s === 403) message = 'ElevenLabs rejected the API key';
    else if (s === 429) message = 'ElevenLabs is busy. Please try again in a minute.';
    else if (s === 404) message = 'The configured ElevenLabs voice was not found';
    else if (s === 400 || s === 422)
      message = `ElevenLabs couldn’t read the request${detail ? `: ${detail.slice(0, 200)}` : ''}`;
    else message = 'ElevenLabs is having trouble right now';
    return new ElevenLabsError(message, s, code);
  }
}
