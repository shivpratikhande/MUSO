import { validateEnv } from './env.js';

const base = {
  DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
  REDIS_URL: 'redis://localhost:6379',
  JWT_ACCESS_SECRET: 'x'.repeat(32),
  S3_PUBLIC_ENDPOINT: 'http://localhost:9000',
  S3_ACCESS_KEY_ID: 'k',
  S3_SECRET_ACCESS_KEY: 's',
  PAYMENTS_SIGNING_SECRET: 'y'.repeat(32),
  PUBLIC_API_URL: 'http://localhost:4000',
};

describe('validateEnv', () => {
  it('applies defaults', () => {
    const env = validateEnv(base);
    expect(env.PORT).toBe(4000);
    expect(env.NODE_ENV).toBe('development');
    expect(env.CORS_ORIGINS).toEqual([]);
  });

  it('parses CORS origins list', () => {
    const env = validateEnv({ ...base, CORS_ORIGINS: 'http://a.com, http://b.com,' });
    expect(env.CORS_ORIGINS).toEqual(['http://a.com', 'http://b.com']);
  });

  it('rejects a missing DATABASE_URL', () => {
    const { DATABASE_URL: _omit, ...rest } = base;
    expect(() => validateEnv(rest)).toThrow(/DATABASE_URL/);
  });

  it('rejects a non-postgres DATABASE_URL', () => {
    expect(() => validateEnv({ ...base, DATABASE_URL: 'mysql://x@y/z' })).toThrow(/DATABASE_URL/);
  });
});

describe('validateEnv secrets', () => {
  it('rejects a weak JWT secret', () => {
    expect(() =>
      validateEnv({
        DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
        REDIS_URL: 'redis://localhost:6379',
        JWT_ACCESS_SECRET: 'short',
        S3_PUBLIC_ENDPOINT: 'http://localhost:9000',
        S3_ACCESS_KEY_ID: 'k',
        S3_SECRET_ACCESS_KEY: 's',
      }),
    ).toThrow(/JWT_ACCESS_SECRET/);
  });
});

describe('validateEnv payments', () => {
  it('refuses the sandbox payment provider in production', () => {
    expect(() => validateEnv({ ...base, NODE_ENV: 'production' })).toThrow(
      /sandbox provider cannot be used in production/,
    );
  });

  it('allows it in production only with the explicit demo opt-in', () => {
    const env = validateEnv({
      ...base,
      NODE_ENV: 'production',
      ALLOW_SANDBOX_PAYMENTS_IN_PRODUCTION: 'true',
    });
    expect(env.PAYMENTS_PROVIDER).toBe('sandbox');
  });
});

describe('FIRECRAWL_API_KEY', () => {
  it('is optional, and an empty value counts as unset', () => {
    expect(validateEnv(base).FIRECRAWL_API_KEY).toBeUndefined();
    expect(validateEnv({ ...base, FIRECRAWL_API_KEY: '' }).FIRECRAWL_API_KEY).toBeUndefined();
    expect(validateEnv({ ...base, FIRECRAWL_API_KEY: ' fc-abc ' }).FIRECRAWL_API_KEY).toBe(
      'fc-abc',
    );
    expect(validateEnv(base).FIRECRAWL_API_URL).toBe('https://api.firecrawl.dev');
  });
});

describe('ElevenLabs env', () => {
  it('is optional, with a default voice and model', () => {
    const env = validateEnv({ ...base, ELEVENLABS_API_KEY: '' });
    expect(env.ELEVENLABS_API_KEY).toBeUndefined();
    expect(env.ELEVENLABS_VOICE_ID).toBe('JBFqnCBsd6RMkjVDRZzb');
    expect(env.ELEVENLABS_MODEL_ID).toBe('eleven_multilingual_v2');
  });

  it('keeps a configured key and rejects a malformed voice id', () => {
    expect(validateEnv({ ...base, ELEVENLABS_API_KEY: ' sk_test ' }).ELEVENLABS_API_KEY).toBe(
      'sk_test',
    );
    expect(() => validateEnv({ ...base, ELEVENLABS_VOICE_ID: 'not a voice/../' })).toThrow(
      /ELEVENLABS_VOICE_ID/,
    );
  });
});
