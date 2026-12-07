// Live projections in the style of WCA Live's projection mode, and the time
// needed to pass first place.

import { averageOf, DNF_V, type Format, type ModelInput, type SimResult } from "./model";

const sim = (v: number) => (v === -1 || v === -2 ? DNF_V : v);

/** Entered attempts only (drops empty and skipped slots). */
export const enteredOf = (attempts: number[]) => attempts.filter((v) => v !== 0);

/**
 * Projected result from the attempts so far. Average formats: mean of 3 uses
 * the mean so far; average of 5 uses the mean of 1-2 attempts, the median of 3,
 * the mean of the middle two of 4, and the trimmed mean of 5. Best-of formats:
 * the best so far. DNF_V for DNF, null with no attempts.
 */
export function projected(attempts: number[], fmt: Format): number | null {
  const a = enteredOf(attempts).map(sim);
  const k = a.length;
  if (k === 0) return null;
  if (fmt.sortBy === "single") return Math.min(...a);
  const s = [...a].sort((x, y) => x - y);
  const mean = (xs: number[]) => (xs.some((x) => x >= DNF_V) ? DNF_V : Math.round(xs.reduce((t, x) => t + x, 0) / xs.length));
  if (fmt.kind === "mo3") return k >= fmt.n ? averageOf(a, fmt.n, "mo3") : mean(a);
  if (k >= 5) return averageOf(a, 5, "ao5");
  if (k <= 2) return mean(a);
  if (k === 3) return s[1]!;
  return mean([s[1]!, s[2]!]);
}

/** Best single so far (DNF_V if none). */
export const bestOf = (attempts: number[]) => Math.min(DNF_V, ...enteredOf(attempts).map(sim).filter((v) => v > 0));

/** Whether a competitor has finished the round (all attempts, or stopped by the cutoff). */
export function isDone(attempts: number[], fmt: Format): boolean {
  const a = enteredOf(attempts);
  if (a.length >= fmt.n) return true;
  const c = fmt.cutoff;
  if (c && a.length >= c.attempts) return !a.slice(0, c.attempts).some((v) => v > 0 && v < c.limit);
  return false;
}

/**
 * Where a final stands for the win-chance line: `kAll` = attempt rounds every
 * finalist has done (fixed points), `x` = the field's average progress (the
 * moving point). A finished result counts as all attempts, so a cutoff miss
 * or a second group that hasn't started doesn't pin the line in place.
 */
export function roundProgress(field: number[][], fmt: Format): { kAll: number; x: number } {
  if (field.length === 0) return { kAll: 0, x: 0 };
  const done = field.map((a) => (isDone(a, fmt) ? fmt.n : Math.min(fmt.n, enteredOf(a).length)));
  return { kAll: Math.min(...done), x: done.reduce((s, v) => s + v, 0) / field.length };
}

/** One entered attempt: competitor and attempt number (1-based). */
export type AttemptRef = [rid: number, k: number];

export interface OrderRow {
  rid: number;
  attempts: number[];
  /** When WCA Live last saw an entry for this result (ms), if ever. */
  enteredAt: number | null;
  /** Incoming seed; lower seeds (bigger numbers) usually go first. */
  seed: number;
}

/**
 * The order a final's attempts came in, for the win-chance line. Keeps `prev`
 * (what this page has already seen, oldest first, minus anything since
 * removed) and appends the attempts it hasn't seen. Those are ordered by an
 * estimated entry time: WCA Live only stamps a result's latest entry, so each
 * earlier attempt is placed `gapMs` before the next. Ties go lowest seed
 * first, as in a 3x3 final.
 */
export function attemptOrder(rows: OrderRow[], prev: AttemptRef[], gapMs: number, now = Date.now()): AttemptRef[] {
  const count = new Map(rows.map((r) => [r.rid, enteredOf(r.attempts).length]));
  const seen = new Set<string>();
  const out: AttemptRef[] = [];
  for (const [rid, k] of prev) {
    const id = `${rid}:${k}`;
    if (k >= 1 && k <= (count.get(rid) ?? 0) && !seen.has(id)) {
      seen.add(id);
      out.push([rid, k]);
    }
  }
  const fresh: { ref: AttemptRef; t: number; seed: number }[] = [];
  for (const r of rows) {
    const c = count.get(r.rid)!;
    const last = r.enteredAt ?? now;
    for (let k = 1; k <= c; k++)
      if (!seen.has(`${r.rid}:${k}`)) fresh.push({ ref: [r.rid, k], t: last - (c - k) * gapMs, seed: r.seed });
  }
  fresh.sort((a, b) => a.t - b.t || b.seed - a.seed || a.ref[1] - b.ref[1]);
  return [...out, ...fresh.map((f) => f.ref)];
}

/** Rough time between a competitor's attempts being entered: a minute or so plus solving time. */
export function attemptGap(singles: (number | undefined)[]): number {
  const s = singles.filter((v): v is number => !!v && v > 0).sort((a, b) => a - b);
  const median = s.length ? s[s.length >> 1]! : 1000;
  return 45_000 + median * 15; // centiseconds × 1.5 → ms
}

/**
 * Where the line's "everyone has done attempt k" marks go: for each k, the
 * first position in `order` by which every row has done k attempts (or has
 * finished, e.g. missed a cutoff). Marks not reached yet are left out.
 */
export function roundMarks(rows: OrderRow[], order: AttemptRef[], fmt: Format): { k: number; x: number }[] {
  const target = new Map(rows.map((r) => [r.rid, isDone(r.attempts, fmt) ? enteredOf(r.attempts).length : fmt.n]));
  const got = new Map(rows.map((r) => [r.rid, 0]));
  const marks: { k: number; x: number }[] = [];
  const check = (x: number) => {
    for (let k = marks.length + 1; k <= fmt.n; k++) {
      if (![...got].every(([rid, c]) => c >= Math.min(k, target.get(rid)!))) return;
      marks.push({ k, x });
    }
  };
  if (rows.length === 0) return marks;
  order.forEach(([rid], i) => {
    if (got.has(rid)) got.set(rid, got.get(rid)! + 1);
    check(i + 1);
  });
  return marks;
}

/**
 * Which finalists get a colour on the live odds charts, and which one: the
 * `k` with the highest win chance at any point so far, walking the line from
 * the start. A finalist keeps their colour slot for the rest of the final;
 * someone new who climbs in takes a free slot (the one freed by whoever they
 * pushed out), so a change of leader never repaints the lines.
 */
export function colorSlots(history: Map<number, number>[], k = 5): Map<number, number> {
  const peak = new Map<number, number>();
  const slot = new Map<number, number>();
  for (const win of history) {
    for (const [rid, w] of win) if (w > (peak.get(rid) ?? -1)) peak.set(rid, w);
    const top = [...peak].sort((a, b) => b[1] - a[1] || a[0] - b[0]).slice(0, k).map(([rid]) => rid);
    const keep = new Set(top);
    for (const rid of [...slot.keys()]) if (!keep.has(rid)) slot.delete(rid);
    const used = new Set(slot.values());
    for (const rid of top) {
      if (slot.has(rid)) continue;
      let s = 0;
      while (used.has(s)) s++;
      slot.set(rid, s);
      used.add(s);
    }
  }
  return slot;
}

/**
 * What's mathematically settled among these competitors: `clinched` is the one
 * whose result with DNFs on every remaining attempt still beats everyone
 * else's best possible result (0.01s on every remaining attempt), and `alive`
 * holds everyone who can still finish first. Ties count as not settled.
 */
export function settled(field: { rid: number; attempts: number[] }[], fmt: Format): { clinched: number | null; alive: Set<number> } {
  const range = field.map((f) => ({ rid: f.rid, best: finalWith(f.attempts, fmt, 1), worst: finalWith(f.attempts, fmt, DNF_V) }));
  const alive = new Set<number>();
  let clinched: number | null = null;
  for (const r of range) {
    const others = range.filter((o) => o !== r);
    if (r.best < DNF_V && others.every((o) => r.best <= o.worst)) alive.add(r.rid);
    if (r.worst < DNF_V && others.every((o) => r.worst < o.best)) clinched = r.rid;
  }
  if (field.length === 1) clinched = field[0]!.rid;
  return { clinched, alive };
}

/**
 * Keeps 100% for a clinched win and 0% for someone who can't win: a finalist
 * who won every simulation without having clinched gets just under 100%, and
 * one who won none but could still finish first gets just over 0%.
 */
export function settleWins(r: SimResult, inputs: ModelInput[], fmt: Format): SimResult {
  if (!r.sims) return r;
  const who = inputs.filter((c) => c.eligible).map((c) => ({ rid: c.rid, attempts: c.fixed.map((v) => v ?? 0) }));
  const { clinched, alive } = settled(who, fmt);
  const eps = 0.5 / r.sims;
  const win = r.win.map((w, i) => {
    const rid = r.rids[i]!;
    if (Number.isNaN(w)) return w;
    if (w >= 1 && rid !== clinched) return 1 - eps;
    if (w <= 0 && alive.has(rid)) return eps;
    return w;
  });
  return { ...r, win };
}

/**
 * Best and worst possible average (BPA / WPA) for an average of 5: known once
 * 4 attempts are in (the 5th as the best, or as a DNF), and the result itself
 * after 5. Null for other formats or before attempt 4.
 */
export function possibleRange(attempts: number[], fmt: Format): { bpa: number; wpa: number } | null {
  if (fmt.sortBy !== "average" || fmt.kind !== "ao5" || fmt.n !== 5) return null;
  const k = enteredOf(attempts).length;
  if (k < 4) return null;
  if (k >= 5) {
    const r = averageOf(enteredOf(attempts).map(sim), 5, "ao5");
    return { bpa: r, wpa: r };
  }
  return { bpa: finalWith(attempts, fmt, 1), wpa: finalWith(attempts, fmt, DNF_V) };
}

/** Final result if every remaining attempt were `x`. */
function finalWith(attempts: number[], fmt: Format, x: number): number {
  const a = enteredOf(attempts).map(sim);
  while (a.length < fmt.n) a.push(x);
  if (fmt.sortBy === "single") return Math.min(...a);
  return averageOf(a, fmt.n, fmt.kind === "bo" ? (fmt.n === 5 ? "ao5" : "mo3") : fmt.kind);
}

/**
 * The same time on every remaining attempt that would put this competitor's
 * result strictly ahead of `target`: centiseconds, null when done. When no
 * time can: "slip" if they could still finish ahead of the leader (whose
 * attempts are `leader`) should the leader's remaining attempts go badly,
 * "out" if not even that would do it.
 */
export function toPass(attempts: number[], fmt: Format, target: number, leader?: number[]): number | "out" | "slip" | null {
  if (isDone(attempts, fmt)) return null;
  if (!(target < DNF_V)) return null;
  const best = finalWith(attempts, fmt, 1);
  if (best >= target) return leader && best < finalWith(leader, fmt, DNF_V) ? "slip" : "out";
  let lo = 1, hi = target; // finalWith(lo) < target
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (finalWith(attempts, fmt, mid) < target) lo = mid;
    else hi = mid;
  }
  return lo;
}
