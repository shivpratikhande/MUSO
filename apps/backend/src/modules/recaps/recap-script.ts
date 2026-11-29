/**
 * Writes the spoken event recap from aggregated MUSO data. Pure and deterministic: the same data
 * always gives the same script, so the script doubles as the audio cache key (unchanged script,
 * no new ElevenLabs call). Volatile numbers are rounded for the same reason.
 *
 * Target: roughly 60–160 words, i.e. 30–60 seconds of speech.
 */

export interface RecapPerson {
  displayName: string | null;
  username: string | null;
}

export interface RecapData {
  event: {
    title: string;
    venueName: string;
    city: string;
    status: 'LIVE' | 'COMPLETED';
  };
  /** Stage names in billing order (headliner first). */
  lineup: string[];
  clips: { total: number; photos: number; videos: number; creators: number };
  /** Most-watched clips first, by server-verified watch time. */
  topClips: (RecapPerson & { watchSeconds: number; viewers: number })[];
  /** Funded or distributed pools only (never drafts or cancelled ones). */
  pools: { sponsorName: string; budgetMinor: number; currency: string }[];
  /** Highest earners across the event's pools, highest first. */
  topEarners: (RecapPerson & { amountMinor: number; currency: string })[];
  /** True while pools are still running or awaiting payout (amounts are estimates). */
  earningsEstimated: boolean;
  tips: { count: number; totals: { currency: string; amountMinor: number }[] };
}

const MAX_LINEUP = 4;
const MAX_NAMED = 3;

export function buildRecapScript(d: RecapData): string {
  const live = d.event.status === 'LIVE';
  const parts: string[] = [];

  const title = clean(d.event.title, 80) || 'this event';
  const where = [clean(d.event.venueName, 60), clean(d.event.city, 40)].filter(Boolean).join(', ');
  parts.push(
    live
      ? `Here’s your live MUSO update from ${title}${where ? ` at ${where}` : ''}.`
      : `Here’s your MUSO recap of ${title}${where ? ` at ${where}` : ''}.`,
  );

  // Lineup
  const acts = d.lineup.map((a) => clean(a, 40)).filter(Boolean);
  if (acts.length === 1) {
    parts.push(live ? `${acts[0]} is on the bill.` : `${acts[0]} took the stage.`);
  } else if (acts.length > 1) {
    const shown = acts.slice(0, MAX_LINEUP);
    const rest = acts.length - shown.length;
    const others = rest > 0 ? [...shown.slice(1), plural(rest, 'more act')] : shown.slice(1);
    parts.push(`The show ${live ? 'is' : 'was'} headlined by ${shown[0]}, with ${list(others)}.`);
  }

  // Clips
  const c = d.clips;
  if (c.total === 0) {
    parts.push(
      live
        ? 'No fan clips have been posted yet, so this is your chance to capture the first moment.'
        : 'No fan clips were posted this time, so the best moments live on with everyone who was there.',
    );
  } else {
    const kinds =
      c.photos > 0 && c.videos > 0
        ? `: ${plural(c.photos, 'photo')} and ${plural(c.videos, 'video')}`
        : '';
    const from = c.creators > 1 ? ` from ${number(c.creators)} different creators` : '';
    parts.push(
      `Fans ${live ? 'have posted' : 'posted'} ${plural(c.total, c.videos === 0 ? 'photo' : c.photos === 0 ? 'video' : 'clip')}${from}${kinds}.`,
    );
  }

  // Most-watched clips
  const watched = d.topClips.filter((t) => t.watchSeconds > 0).slice(0, MAX_NAMED);
  if (watched.length) {
    const top = watched[0]!;
    const viewers = top.viewers > 1 ? ` across ${number(top.viewers)} viewers` : '';
    parts.push(
      `The most-watched clip ${live ? 'so far is' : 'came'} from ${person(top)}, with ${duration(top.watchSeconds)} of verified watch time${viewers}.`,
    );
    if (watched.length === 2) {
      parts.push(`In second place${live ? ' so far' : ''}: ${person(watched[1]!)}.`);
    } else if (watched.length === 3) {
      parts.push(`${list(watched.slice(1).map(person))} round out the top three.`);
    }
  }

  // Reward pools
  if (d.pools.length === 1) {
    const p = d.pools[0]!;
    parts.push(
      `${clean(p.sponsorName, 60) || 'A sponsor'} ${live ? 'is backing' : 'backed'} creators with a ${money(p.budgetMinor, p.currency)} reward pool, shared by verified watch time.`,
    );
  } else if (d.pools.length > 1) {
    parts.push(
      `${number(d.pools.length)} sponsor reward pools ${live ? 'are' : 'were'} on the table, worth ${moneyTotals(d.pools.map((p) => ({ amountMinor: p.budgetMinor, currency: p.currency })))} in total.`,
    );
  }
  if (d.pools.length) {
    const earners = d.topEarners.filter((e) => e.amountMinor > 0).slice(0, MAX_NAMED);
    if (earners.length === 0) {
      parts.push(
        live
          ? 'No clip has qualified for a share yet, so there’s still everything to play for.'
          : 'Payouts are still being worked out.',
      );
    } else {
      const first = earners[0]!;
      const rest = earners
        .slice(1)
        .map((e) => `${person(e)} with ${money(e.amountMinor, e.currency)}`);
      parts.push(
        d.earningsEstimated
          ? `${person(first)} leads the estimated payouts with ${money(first.amountMinor, first.currency)}${rest.length ? `, followed by ${list(rest)}` : ''}.`
          : `Top earner ${person(first)} took home ${money(first.amountMinor, first.currency)}${rest.length ? `, followed by ${list(rest)}` : ''}.`,
      );
    }
  }

  // Tips
  const tipTotals = d.tips.totals.filter((t) => t.amountMinor > 0);
  if (d.tips.count > 0 && tipTotals.length) {
    parts.push(
      `Fans ${live ? 'have sent' : 'sent'} ${plural(d.tips.count, 'tip')} worth ${moneyTotals(tipTotals)} straight to the creators.`,
    );
  }

  parts.push(
    live
      ? 'Open MUSO to catch every moment as it happens.'
      : 'Thanks for being part of it. Relive every moment on MUSO.',
  );
  return parts.join(' ');
}

// ───────────────────────────── Helpers ─────────────────────────────

const EMAIL = /[^\s@]+@[^\s@]+\.[^\s@]+/;

/**
 * User-supplied text made safe to speak: one line, no markup ElevenLabs could interpret
 * (e.g. `<break>` tags), no email addresses, bounded length.
 */
function clean(s: string | null | undefined, max: number): string {
  if (!s) return '';
  const one = s
    .replace(/[<>{}[\]\\]/g, ' ')
    // Control characters (newlines, tabs, etc.)
    .replace(/\p{Cc}/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!one || EMAIL.test(one)) return '';
  return one.length > max ? `${one.slice(0, max - 1).trimEnd()}…` : one;
}

/** Display name, then username, never an email. */
function person(p: RecapPerson): string {
  return clean(p.displayName, 40) || clean(p.username, 30) || 'a fan';
}

const number = (n: number) => n.toLocaleString('en-US');

function plural(n: number, word: string): string {
  return `${number(n)} ${n === 1 ? word : `${word}s`}`;
}

function list(items: string[]): string {
  if (items.length <= 1) return items[0] ?? '';
  return `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
}

/** Rounded so the script (and cache key) doesn't change with every extra second watched. */
function duration(seconds: number): string {
  if (seconds < 60) return 'under a minute';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return plural(minutes, 'minute');
  const hours = Math.floor(minutes / 60);
  const rem = minutes % 60;
  return rem >= 30
    ? `over ${hours === 1 ? 'an hour and a half' : `${hours} and a half hours`}`
    : `over ${hours === 1 ? 'an hour' : `${hours} hours`}`;
}

/** Spoken money, rounded to whole units (cents are noise in a recap). */
function money(minor: number, currency: string): string {
  const major = minor / 100;
  const whole = major >= 1 ? Math.round(major) : null;
  const amount = whole !== null ? number(whole) : major.toFixed(2);
  if (currency === 'INR') return `${amount} ${whole === 1 ? 'rupee' : 'rupees'}`;
  if (currency === 'USD') return `${amount} ${whole === 1 ? 'dollar' : 'dollars'} in USDC`;
  return `${amount} ${currency}`;
}

function moneyTotals(items: { amountMinor: number; currency: string }[]): string {
  const sums = new Map<string, number>();
  for (const i of items) sums.set(i.currency, (sums.get(i.currency) ?? 0) + i.amountMinor);
  return list(
    [...sums.entries()]
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([currency, minor]) => money(minor, currency)),
  );
}
