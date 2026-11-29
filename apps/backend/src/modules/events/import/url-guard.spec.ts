import { UnsafeUrlError, assertPublicHttpUrl, assertPublicUrl, isBlockedIp } from './url-guard.js';

const publicLookup = async () => ['93.184.216.34'];

describe('isBlockedIp', () => {
  it.each([
    '127.0.0.1',
    '10.1.2.3',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.10',
    '169.254.169.254',
    '100.64.0.1',
    '0.0.0.0',
    '224.0.0.1',
    '255.255.255.255',
    '::1',
    '::',
    'fc00::1',
    'fd12:3456::1',
    'fe80::1',
    '::ffff:127.0.0.1',
    '::ffff:7f00:1',
    '::ffff:a00:1',
  ])('blocks %s', (ip) => {
    expect(isBlockedIp(ip)).toBe(true);
  });

  it.each(['93.184.216.34', '8.8.8.8', '172.32.0.1', '2606:4700:4700::1111', '::ffff:8.8.8.8'])(
    'allows %s',
    (ip) => {
      expect(isBlockedIp(ip)).toBe(false);
    },
  );

  it('refuses things that are not IPs', () => {
    expect(isBlockedIp('example.com')).toBe(true);
  });
});

describe('assertPublicHttpUrl', () => {
  it.each([
    'https://www.songkick.com/concerts/123',
    'http://example.com/events?id=1',
    'https://example.com:443/x',
    'https://93.184.216.34/x',
  ])('accepts %s', (url) => {
    expect(() => assertPublicHttpUrl(url)).not.toThrow();
  });

  it.each([
    ['ftp://example.com/file', /http\(s\)/],
    ['file:///etc/passwd', /http\(s\)/],
    ['javascript:alert(1)', /http\(s\)/],
    ['gopher://example.com', /http\(s\)/],
    ['not a url', /valid/],
    ['http://localhost:4000/v1', /not publicly reachable|ports/],
    ['http://localhost/v1', /not publicly reachable/],
    ['http://api.localhost/', /not publicly reachable/],
    ['http://printer.local/', /not publicly reachable/],
    ['http://metadata.google.internal/', /not publicly reachable/],
    ['http://intranet/', /not publicly reachable/],
    ['http://127.0.0.1/', /not publicly reachable/],
    ['http://2130706433/', /not publicly reachable/], // decimal 127.0.0.1
    ['http://0x7f.1/', /not publicly reachable/], // hex shorthand
    ['http://017700000001/', /not publicly reachable/], // octal
    ['http://169.254.169.254/latest/meta-data', /not publicly reachable/],
    ['http://192.168.0.1/admin', /not publicly reachable/],
    ['http://[::1]/', /not publicly reachable/],
    ['http://[::ffff:127.0.0.1]/', /not publicly reachable/],
    ['http://[fd00::1]/', /not publicly reachable/],
    ['https://user:pass@example.com/', /username or password/],
    ['https://example.com:8080/', /ports/],
  ])('rejects %s', (url, msg) => {
    expect(() => assertPublicHttpUrl(url)).toThrow(UnsafeUrlError);
    expect(() => assertPublicHttpUrl(url)).toThrow(msg);
  });
});

describe('assertPublicUrl (with DNS)', () => {
  it('accepts a host that resolves to public addresses', async () => {
    const url = await assertPublicUrl('https://tickets.example.com/e/1', publicLookup);
    expect(url.hostname).toBe('tickets.example.com');
  });

  it('rejects a host that resolves to a private address (e.g. 127.0.0.1.nip.io)', async () => {
    await expect(
      assertPublicUrl('http://127.0.0.1.nip.io/', async () => ['127.0.0.1']),
    ).rejects.toThrow(/not publicly reachable/);
  });

  it('rejects when any resolved address is private', async () => {
    await expect(
      assertPublicUrl('https://mixed.example.com/', async () => ['93.184.216.34', '10.0.0.5']),
    ).rejects.toThrow(UnsafeUrlError);
  });

  it('rejects a host that does not resolve', async () => {
    await expect(
      assertPublicUrl('https://nope.example.com/', async () => {
        throw new Error('ENOTFOUND');
      }),
    ).rejects.toThrow(/could not be found/);
    await expect(assertPublicUrl('https://empty.example.com/', async () => [])).rejects.toThrow(
      /could not be found/,
    );
  });

  it('does not look up IP literals, and still blocks private ones', async () => {
    const lookup = vi.fn(publicLookup);
    await assertPublicUrl('https://8.8.8.8/', lookup);
    expect(lookup).not.toHaveBeenCalled();
    await expect(assertPublicUrl('http://10.0.0.1/', lookup)).rejects.toThrow(UnsafeUrlError);
  });
});
