/**
 * The in-flight guard (settled design §10): a fair-share knob for a shared
 * proxy, **off by default**. When `GUARD_HOURS_PER_DAY` is set, the `Person` DO
 * measures what Cloudflare bills it for — wall time with at least one relayed
 * request in flight, as a **union** (two devices watching at once count once),
 * per UTC day — and at the cap refuses new relays.
 *
 * Counted **in memory** (the DO is awake while anything is in flight, so memory
 * is safe): the clock runs from the first in-flight request to the last one's
 * end and is advanced on every frame, at each end and by the liveness alarm.
 * Persisted only by the alarm and when the last in-flight request ends — never
 * per frame (≈ 144,000 row writes a day against the free plan's 100,000).
 */

const DAY_MS = 86_400_000;

/** `YYYY-MM-DD` (UTC) of a time. */
export function utcDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

export function nextUtcMidnight(ms: number): number {
  return Math.floor(ms / DAY_MS) * DAY_MS + DAY_MS;
}

/** `GUARD_HOURS_PER_DAY` as a cap in ms; unset, blank, zero, negative or not a
 *  number → `null` (no cap: nothing measured or persisted). */
export function capFromEnv(raw: string | undefined): number | null {
  const text = (raw ?? "").trim();
  if (!text) return null;
  const hours = Number(text);
  if (!Number.isFinite(hours) || hours <= 0) return null;
  return Math.round(hours * 3_600_000);
}

export interface GuardView {
  capped: boolean;
  resetsAt: number | null;
}

export class InFlightGuard {
  /** The UTC day `ms` counts toward; loaded from storage by the DO's constructor. */
  day: string | null;
  ms: number;
  private inFlight = 0;
  /** What storage holds, so an unchanged count is not written again. */
  private saved: { day: string | null; ms: number };
  /** Counted up to here; null while nothing is in flight. */
  private since: number | null = null;

  constructor(
    /** Read on every use, so a change of the var applies at once. */
    private readonly cap: () => number | null,
    loaded: { day: string | null; ms: number },
    private readonly save: (day: string, ms: number) => void,
  ) {
    this.day = loaded.day;
    this.ms = loaded.ms;
    this.saved = { ...loaded };
  }

  get active(): boolean {
    return this.cap() !== null;
  }

  get pending(): number {
    return this.inFlight;
  }

  /** Count time up to `now`, splitting it at each 00:00 UTC (a new day starts
   *  from zero; the remainder counts toward it). */
  advance(now: number): void {
    // Nothing running: nothing to count (a stale day reads as zero, `capped`).
    if (!this.active || this.since === null) return;
    let t = this.since;
    while (t < now) {
      const until = Math.min(now, nextUtcMidnight(t));
      const day = utcDay(t);
      if (this.day !== day) {
        this.day = day;
        this.ms = 0;
      }
      this.ms += until - t;
      t = until;
    }
    this.since = now;
  }

  begin(now: number): void {
    if (!this.active) return;
    this.advance(now);
    if (this.inFlight === 0) this.since = now;
    this.inFlight++;
  }

  /** One request ended; when it was the last, the count is persisted. */
  end(now: number): void {
    if (!this.active) {
      this.inFlight = Math.max(0, this.inFlight - 1);
      return;
    }
    this.advance(now);
    this.inFlight = Math.max(0, this.inFlight - 1);
    if (this.inFlight === 0) {
      this.since = null;
      this.persist();
    }
  }

  persist(): void {
    if (!this.active || this.day === null) return;
    // The alarm persists every minute; an idle minute writes nothing.
    if (this.saved.day === this.day && this.saved.ms === this.ms) return;
    this.save(this.day, this.ms);
    this.saved = { day: this.day, ms: this.ms };
  }

  capped(now: number): boolean {
    const cap = this.cap();
    return cap !== null && this.day === utcDay(now) && this.ms >= cap;
  }

  view(now: number): GuardView {
    if (!this.active) return { capped: false, resetsAt: null };
    return { capped: this.capped(now), resetsAt: nextUtcMidnight(now) };
  }
}
