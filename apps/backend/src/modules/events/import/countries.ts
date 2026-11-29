/**
 * Country name / code → ISO 3166-1 alpha-2, built from the runtime's ICU data
 * (`Intl.DisplayNames`) instead of a hand-maintained table.
 */

/** Region codes ICU knows that are not ISO 3166-1 countries (or are aliases). */
const NOT_COUNTRIES = new Set([
  'AC',
  'CP',
  'CQ',
  'DG',
  'EA',
  'EU',
  'EZ',
  'IC',
  'QO',
  'TA',
  'UK',
  'UN',
  'XA',
  'XB',
]);

const ALIASES: Record<string, string> = {
  usa: 'US',
  'u.s.': 'US',
  'u.s.a.': 'US',
  'united states of america': 'US',
  america: 'US',
  uk: 'GB',
  'u.k.': 'GB',
  'great britain': 'GB',
  britain: 'GB',
  england: 'GB',
  scotland: 'GB',
  wales: 'GB',
  'northern ireland': 'GB',
  uae: 'AE',
  'south korea': 'KR',
  korea: 'KR',
  'north korea': 'KP',
  russia: 'RU',
  holland: 'NL',
  'the netherlands': 'NL',
  'czech republic': 'CZ',
  turkey: 'TR',
  'ivory coast': 'CI',
  vietnam: 'VN',
  bharat: 'IN',
  // Common ISO alpha-3 codes.
  ind: 'IN',
  gbr: 'GB',
  deu: 'DE',
  fra: 'FR',
  esp: 'ES',
  ita: 'IT',
  nld: 'NL',
  can: 'CA',
  aus: 'AU',
  jpn: 'JP',
  sgp: 'SG',
  are: 'AE',
  bra: 'BR',
  mex: 'MX',
};

const fold = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[’']/g, '')
    .replace(/\s+/g, ' ')
    .trim();

let cache: { codes: Set<string>; byName: Map<string, string> } | null = null;

function tables() {
  if (cache) return cache;
  const codes = new Set<string>();
  const byName = new Map<string, string>();
  const names = new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' });
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  for (const a of A) {
    for (const b of A) {
      const code = a + b;
      if (NOT_COUNTRIES.has(code)) continue;
      let name: string | undefined;
      try {
        name = names.of(code);
      } catch {
        continue;
      }
      if (!name || name === code || name === 'Unknown Region') continue;
      codes.add(code);
      byName.set(fold(name), code);
      // "Bosnia & Herzegovina" → also "bosnia and herzegovina"
      if (name.includes('&')) byName.set(fold(name.replace(/&/g, 'and')), code);
    }
  }
  for (const [alias, code] of Object.entries(ALIASES)) byName.set(alias, code);
  cache = { codes, byName };
  return cache;
}

/** ISO alpha-2 code for a code, alpha-3 code or English country name; undefined if unknown. */
export function toCountryCode(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined;
  const raw = v.trim();
  if (!raw || raw.length > 80) return undefined;
  const { codes, byName } = tables();
  if (/^[A-Za-z]{2}$/.test(raw)) {
    const up = raw.toUpperCase();
    if (up === 'UK') return 'GB';
    return codes.has(up) ? up : undefined;
  }
  const key = fold(raw).replace(/^the /, '');
  return byName.get(key) ?? byName.get(fold(raw));
}
