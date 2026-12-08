// The order a final's attempts really came in. WCA Live only keeps when each
// result was last saved, so something has to watch the final as it happens
// and note when each attempt first appears. The Cloudflare Worker (worker/)
// does that with `observe`; the page turns what it recorded into the steps of
// the win-chance line with `timeline`. Kept free of browser and Worker APIs so
// both, and the tests, can use it.

/** How an attempt was seen: as it came in, as a changed value, or already there when the watcher first looked. */
export const SEEN = 0;
export const FIX = 1;
export const EARLY = 2;
export type Kind = typeof SEEN | typeof FIX | typeof EARLY;

/** [registrant id, attempt number (1-based), value in centiseconds, seen at (ms), kind] */
export type OrderEvent = [rid: number, k: number, v: number, t: number, kind: Kind];

export interface RoundLog {
  event: string;
  number: number;
  finished: boolean;
  events: OrderEvent[];
}

/** What the Worker serves and the nightly job archives as public/oc-data/<comp>/order.json. */
export interface OrderFeed {
  comp: string;
  updatedAt: number;
  rounds: Record<string, RoundLog>;
}

export interface SeenResult {
  rid: number;
  attempts: number[];
  enteredAt?: string | null;
}

/** Attempts already in a round further back than this when first looked at count as EARLY. */
const EARLY_MS = 2 * 60_000;

/**
 * Compares one poll of a round with the values seen before (`last`, by
 * registrant id) and returns the new events and the updated values. Values
 * are never forgotten, so a result deleted and re-entered with the same times
 * adds nothing. `first` is true the first time the round is looked at.
 */
export function observe(
  last: Record<string, number[]>,
  results: SeenResult[],
  t: number,
  first: boolean,
): { events: OrderEvent[]; last: Record<string, number[]> } {
  const next: Record<string, number[]> = { ...last };
  const fresh: { e: OrderEvent; at: number }[] = [];
  for (const r of results) {
    const old = last[r.rid] ?? [];
    const vals = [...old];
    const at = r.enteredAt ? Date.parse(r.enteredAt) : t;
    r.attempts.forEach((v, i) => {
      if (!v || old[i] === v) return;
      const kind: Kind = old[i] ? FIX : first && t - at > EARLY_MS ? EARLY : SEEN;
      fresh.push({ e: [r.rid, i + 1, v, t, kind], at });
      vals[i] = v;
    });
    if (vals.length) next[r.rid] = vals;
  }
  // Within one poll: by when WCA Live says the result was saved, then attempt number.
  fresh.sort((a, b) => a.at - b.at || a.e[1] - b.e[1] || a.e[0] - b.e[0]);
  return { events: fresh.map((f) => f.e), last: next };
}

/** One point on the win-chance line: an attempt coming in, or a correction to one. */
export interface Step {
  rid: number;
  k: number;
  v: number;
  /** The value it replaced, for corrections. */
  from?: number;
}

/**
 * The steps of a final's win-chance line. `current` is each finalist's
 * attempts on WCA Live now (only finalists who can win). Recorded events come
 * first, in the order seen; attempts the watcher already found entered are put
 * in `fallback` order (the page's own guess) ahead of them; attempts it never
 * saw follow in `fallback` order. Any recorded value that differs from WCA
 * Live now (a penalty added afterwards) gets a correction step at the end.
 */
export function timeline(current: Map<number, number[]>, log: RoundLog | null, fallback: [number, number][]): Step[] {
  const steps: Step[] = [];
  const known = new Map<number, number[]>();
  const has = (rid: number, k: number) => (current.get(rid)?.filter((v) => v !== 0).length ?? 0) >= k;
  const add = (rid: number, k: number, v: number) => {
    if (!current.has(rid) || !has(rid, k)) return;
    const vals = known.get(rid) ?? [];
    const old = vals[k - 1];
    if (old === v) return;
    steps.push(old === undefined ? { rid, k, v } : { rid, k, v, from: old });
    vals[k - 1] = v;
    known.set(rid, vals);
  };
  if (log) {
    const pos = new Map(fallback.map(([rid, k], i) => [`${rid}:${k}`, i]));
    const early = log.events.filter((e) => e[4] === EARLY);
    early.sort((a, b) => (pos.get(`${a[0]}:${a[1]}`) ?? 1e9) - (pos.get(`${b[0]}:${b[1]}`) ?? 1e9));
    for (const [rid, k, v] of early) add(rid, k, v);
    for (const [rid, k, v, , kind] of log.events) if (kind !== EARLY) add(rid, k, v);
  }
  for (const [rid, k] of fallback) {
    if (known.get(rid)?.[k - 1] !== undefined) continue;
    const v = current.get(rid)?.filter((x) => x !== 0)[k - 1];
    if (v !== undefined) add(rid, k, v);
  }
  for (const [rid, vals] of current) {
    vals.filter((v) => v !== 0).forEach((v, i) => {
      if (known.get(rid)?.[i] !== undefined && known.get(rid)![i] !== v) add(rid, i + 1, v);
    });
  }
  return steps;
}

/** Each finalist's attempts after each step: entry 0 is before the final, entry i after step i. */
export function valuesAt(rids: number[], steps: Step[]): Map<number, number[]>[] {
  const cur = new Map(rids.map((rid) => [rid, [] as number[]]));
  const out = [new Map([...cur].map(([rid, v]) => [rid, [...v]]))];
  for (const s of steps) {
    const vals = [...(cur.get(s.rid) ?? [])];
    vals[s.k - 1] = s.v;
    cur.set(s.rid, vals);
    out.push(new Map([...cur].map(([rid, v]) => [rid, [...v]])));
  }
  return out;
}
