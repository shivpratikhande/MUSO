import { vi } from 'vitest';
import { ElevenLabsClient, ElevenLabsError } from './elevenlabs.client.js';

const MP3 = new Uint8Array([0x49, 0x44, 0x33, 0x04, 0x00]); // "ID3…"

const audio = () => new Response(MP3, { status: 200, headers: { 'Content-Type': 'audio/mpeg' } });
const jsonError = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function client(fetchImpl: typeof fetch) {
  return new ElevenLabsClient({
    apiKey: 'sk_test_secret',
    voiceId: 'JBFqnCBsd6RMkjVDRZzb',
    modelId: 'eleven_multilingual_v2',
    fetchImpl,
  });
}

async function failure(p: Promise<unknown>): Promise<ElevenLabsError> {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(ElevenLabsError);
  return err as ElevenLabsError;
}

describe('ElevenLabsClient.textToSpeech', () => {
  it('posts the documented request and returns the mp3 bytes', async () => {
    const fetchImpl = vi.fn(async () => audio());
    const bytes = await client(fetchImpl as unknown as typeof fetch).textToSpeech(
      '  Hello MUSO.  ',
    );

    expect(bytes).toEqual(MP3);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(
      'https://api.elevenlabs.io/v1/text-to-speech/JBFqnCBsd6RMkjVDRZzb?output_format=mp3_44100_128',
    );
    expect(init.method).toBe('POST');
    const headers = init.headers as Record<string, string>;
    expect(headers['xi-api-key']).toBe('sk_test_secret');
    expect(headers['Content-Type']).toBe('application/json');
    expect(headers['Accept']).toBe('audio/mpeg');
    const body = JSON.parse(init.body as string);
    expect(body).toMatchObject({ text: 'Hello MUSO.', model_id: 'eleven_multilingual_v2' });
    expect(body.voice_settings).toMatchObject({ stability: 0.5, similarity_boost: 0.75 });
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it('url-encodes the voice id and honours a custom base URL', async () => {
    const fetchImpl = vi.fn(async () => audio());
    await new ElevenLabsClient({
      apiKey: 'k',
      voiceId: 'a/b',
      modelId: 'eleven_flash_v2_5',
      baseUrl: 'https://proxy.example/',
      fetchImpl: fetchImpl as unknown as typeof fetch,
    }).textToSpeech('Hi');
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://proxy.example/v1/text-to-speech/a%2Fb?output_format=mp3_44100_128');
    expect(JSON.parse(init.body as string).model_id).toBe('eleven_flash_v2_5');
  });

  it('refuses empty or oversized text without calling the API', async () => {
    const fetchImpl = vi.fn(async () => audio());
    const c = client(fetchImpl as unknown as typeof fetch);
    await failure(c.textToSpeech('   '));
    await failure(c.textToSpeech('x'.repeat(5_001)));
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('maps a rejected key to a non-retryable error that never echoes the key', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonError(401, {
        detail: { status: 'invalid_api_key', message: 'Invalid API key: sk_test_secret' },
      }),
    );
    const err = await failure(client(fetchImpl as unknown as typeof fetch).textToSpeech('Hi'));
    expect(err.status).toBe(401);
    expect(err.code).toBe('invalid_api_key');
    expect(err.message).toBe('ElevenLabs rejected the API key');
    expect(err.message).not.toContain('sk_test_secret');
    expect(err.retryable).toBe(false);
  });

  it('recognises an exhausted quota (sent as a 401)', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonError(401, { detail: { status: 'quota_exceeded', message: 'You have 0 credits' } }),
    );
    const err = await failure(client(fetchImpl as unknown as typeof fetch).textToSpeech('Hi'));
    expect(err.message).toMatch(/quota/);
    expect(err.code).toBe('quota_exceeded');
  });

  it('treats rate limits and outages as retryable', async () => {
    for (const status of [429, 500, 503]) {
      const fetchImpl = vi.fn(async () => new Response('busy', { status }));
      const err = await failure(client(fetchImpl as unknown as typeof fetch).textToSpeech('Hi'));
      expect(err.status).toBe(status);
      expect(err.retryable).toBe(true);
    }
  });

  it('surfaces validation details from a 422', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonError(422, { detail: [{ loc: ['body', 'model_id'], msg: 'model not found' }] }),
    );
    const err = await failure(client(fetchImpl as unknown as typeof fetch).textToSpeech('Hi'));
    expect(err.message).toContain('model not found');
    expect(err.retryable).toBe(false);
  });

  it('reports an unknown voice', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonError(404, { detail: { status: 'voice_not_found', message: 'nope' } }),
    );
    const err = await failure(client(fetchImpl as unknown as typeof fetch).textToSpeech('Hi'));
    expect(err.message).toMatch(/voice was not found/);
  });

  it('wraps network failures and timeouts', async () => {
    const offline = vi.fn(async () => {
      throw new TypeError('fetch failed');
    });
    const err = await failure(client(offline as unknown as typeof fetch).textToSpeech('Hi'));
    expect(err.status).toBeNull();
    expect(err.retryable).toBe(true);

    const slow = vi.fn(async () => {
      throw new DOMException('The operation timed out.', 'TimeoutError');
    });
    const timeout = await failure(client(slow as unknown as typeof fetch).textToSpeech('Hi'));
    expect(timeout.message).toMatch(/too long/);
  });

  it('rejects a 200 that is not audio, or is empty', async () => {
    const html = vi.fn(
      async () =>
        new Response('<html/>', { status: 200, headers: { 'Content-Type': 'text/html' } }),
    );
    await failure(client(html as unknown as typeof fetch).textToSpeech('Hi'));
    const empty = vi.fn(
      async () =>
        new Response(new Uint8Array(), { status: 200, headers: { 'Content-Type': 'audio/mpeg' } }),
    );
    await failure(client(empty as unknown as typeof fetch).textToSpeech('Hi'));
  });

  it('requires an API key', () => {
    expect(() => new ElevenLabsClient({ apiKey: '', voiceId: 'v', modelId: 'm' })).toThrow(
      /API key/,
    );
  });
});
