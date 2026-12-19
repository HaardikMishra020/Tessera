/**
 * A provider's rate limits as its own response headers report them. A provider can enforce
 * several limits at once, each over its own window (Groq: tokens and requests per minute,
 * requests and tokens per day, more on some tiers), so nothing here assumes a window length:
 * every `x-ratelimit-remaining-<kind>` header that comes with an `x-ratelimit-reset-<kind>` is
 * one limit, and the reset says when it refills.
 */

export interface LimitWindow {
  /** The header suffix, e.g. `tokens`, `requests`. */
  kind: string;
  remaining: number;
  limit: number | null;
  /** Epoch milliseconds when the provider says this limit refills. */
  resetAt: number;
}

export interface LimitWait {
  ms: number;
  /** The limit that forces the wait, or `retry-after` when only that header said so. */
  kind: string;
}

type HeaderSource = Headers | Record<string, string | null | undefined> | null | undefined;

const REMAINING = /^x-ratelimit-remaining-(.+)$/;

/**
 * A duration as rate-limit headers write it: `7.66s`, `2m59.56s`, `1h2m3s`, `250ms`, or a bare
 * number of seconds. Null when it cannot be read.
 */
export function parseDurationMs(value: string | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const text = value.trim();
  if (text.length === 0) return null;
  if (/^\d+(\.\d+)?$/.test(text)) return Math.round(Number.parseFloat(text) * 1000);
  const units: Record<string, number> = { h: 3_600_000, m: 60_000, s: 1000, ms: 1 };
  let total = 0;
  let consumed = 0;
  for (const match of text.matchAll(/(\d+(?:\.\d+)?)(ms|h|m|s)/g)) {
    total += Number.parseFloat(match[1] ?? '0') * (units[match[2] ?? 's'] ?? 0);
    consumed += match[0].length;
  }
  return consumed === text.length ? Math.round(total) : null;
}

function entries(headers: HeaderSource): [string, string][] {
  if (!headers) return [];
  if (headers instanceof Headers) return [...headers.entries()];
  return Object.entries(headers).flatMap(([k, v]) =>
    typeof v === 'string' ? [[k.toLowerCase(), v] as [string, string]] : [],
  );
}

/** Every limit the headers report. */
export function readLimitWindows(headers: HeaderSource, now: number): LimitWindow[] {
  const all = new Map(entries(headers));
  const windows: LimitWindow[] = [];
  for (const [name, value] of all) {
    const kind = REMAINING.exec(name)?.[1];
    if (!kind) continue;
    const remaining = Number.parseFloat(value);
    const resetMs = parseDurationMs(all.get(`x-ratelimit-reset-${kind}`));
    if (!Number.isFinite(remaining) || resetMs === null) continue;
    const limit = Number.parseFloat(all.get(`x-ratelimit-limit-${kind}`) ?? '');
    windows.push({
      kind,
      remaining,
      limit: Number.isFinite(limit) ? limit : null,
      resetAt: now + resetMs,
    });
  }
  return windows;
}

/** `retry-after` (seconds or an HTTP date) in milliseconds; null without one. */
export function retryAfterMs(headers: HeaderSource, now: number): number | null {
  const raw = new Map(entries(headers)).get('retry-after');
  if (!raw) return null;
  const seconds = Number.parseFloat(raw);
  if (Number.isFinite(seconds) && /^\s*\d/.test(raw)) return Math.max(0, Math.ceil(seconds * 1000));
  const date = Date.parse(raw);
  return Number.isFinite(date) ? Math.max(0, date - now) : null;
}

/**
 * The last limits a provider reported, kept per provider instance so the next call can wait for
 * a refill instead of spending a request the provider will refuse.
 */
export class RateLimitTracker {
  private windows = new Map<string, LimitWindow>();

  observe(headers: HeaderSource, now: number): void {
    for (const w of readLimitWindows(headers, now)) this.windows.set(w.kind, w);
  }

  /**
   * How long to wait before a request of about `estimatedTokens` tokens: until every limit it
   * would break has refilled. Null when no known limit is in the way.
   */
  waitBefore(estimatedTokens: number, now: number): LimitWait | null {
    let wait: LimitWait | null = null;
    for (const w of this.windows.values()) {
      if (w.resetAt <= now) continue;
      const needed = w.kind.startsWith('token') ? estimatedTokens : 1;
      if (w.remaining >= needed) continue;
      // A request larger than the whole limit never fits; waiting would not help.
      if (w.limit !== null && needed > w.limit) continue;
      const ms = w.resetAt - now;
      if (!wait || ms > wait.ms) wait = { ms, kind: w.kind };
    }
    return wait;
  }

  /** After a refusal: the longest reset among limits that are used up, if any is reported. */
  exhausted(now: number): LimitWait | null {
    let wait: LimitWait | null = null;
    for (const w of this.windows.values()) {
      if (w.resetAt <= now || w.remaining > 0) continue;
      const ms = w.resetAt - now;
      if (!wait || ms > wait.ms) wait = { ms, kind: w.kind };
    }
    return wait;
  }
}

/** `2h 5m`, `3m 10s`, `12s`: for messages a person reads. */
export function formatWait(ms: number): string {
  const s = Math.ceil(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h > 0) return m > 0 ? `${h}h ${m}m` : `${h}h`;
  if (m > 0) return sec > 0 ? `${m}m ${sec}s` : `${m}m`;
  return `${sec}s`;
}
