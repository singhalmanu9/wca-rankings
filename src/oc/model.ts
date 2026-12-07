// The Monte Carlo model behind Finals projections and Live odds.
//
// Each unentered attempt is drawn from the competitor's last 100 solves in the
// event, newer solves more likely (3-month half-life, aged from the day before
// the competition; solves at this competition count as that day). Entered
// attempts are kept as they are. Every simulation draws the same number of
// attempts per competitor whatever is entered, so a change for one competitor
// (an entered attempt, a what-if) doesn't reshuffle anyone else's draws.

export const HALF_LIFE_DAYS = 91.31;
export const FEW_SOLVES = 20;
/** Large finite stand-in for DNF inside the simulation. */
export const DNF_V = 1e9;

export interface Format {
  /** Attempts in the round. */
  n: number;
  kind: "ao5" | "mo3" | "bo";
  sortBy: "average" | "single";
  cutoff?: { attempts: number; limit: number } | null;
}

/** Format of a round from its WCIF format id ("a", "m", "3", "5"...). */
export function formatOf(id: string, cutoff?: { numberOfAttempts: number; attemptResult: number } | null): Format {
  const c = cutoff ? { attempts: cutoff.numberOfAttempts, limit: cutoff.attemptResult } : null;
  switch (id) {
    case "a":
      return { n: 5, kind: "ao5", sortBy: "average", cutoff: c };
    case "m":
      return { n: 3, kind: "mo3", sortBy: "average", cutoff: c };
    default: {
      const n = Number(id) || 1;
      return { n, kind: "bo", sortBy: "single", cutoff: c };
    }
  }
}

export interface ModelInput {
  /** Registrant id. */
  rid: number;
  /** Can win (champion rules); others are left out of the simulation. */
  eligible: boolean;
  /** Solves, oldest first: centiseconds, -1 DNF. */
  solves: number[];
  /** Days before day 0 of each solve (0 = at this competition). */
  ages: number[];
  /** Entered attempts so far (centiseconds, -1 DNF); fixed in every simulation. */
  fixed: (number | null)[];
  /** PR to beat for "PR chance" (average or single, per the format's sort). */
  pr?: number;
}

export interface SimResult {
  rids: number[];
  /** Share of simulations won (ties split). NaN for ineligible competitors. */
  win: number[];
  /** 10th, 50th, 90th percentile of the ranking result (DNF_V for DNF). */
  q10: number[];
  q50: number[];
  q90: number[];
  /** Chance to beat `pr`. */
  prChance: number[];
  sims: number;
  ms: number;
}

/** mulberry32: small, fast, seedable. */
export function rngOf(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const toSim = (v: number) => (v === -1 || v === -2 ? DNF_V : v);

/** Average for the format from n attempts (DNF_V for DNF), rounded to centiseconds like the WCA. */
export function averageOf(a: ArrayLike<number>, n: number, kind: Format["kind"]): number {
  if (kind === "ao5" || (kind === "bo" && n === 5)) {
    if (n !== 5) return DNF_V;
    let min = Infinity, max = -Infinity, sum = 0, dnf = 0;
    for (let i = 0; i < 5; i++) {
      const v = a[i]!;
      if (v >= DNF_V) dnf++;
      if (v < min) min = v;
      if (v > max) max = v;
      sum += v;
    }
    if (dnf >= 2) return DNF_V;
    return Math.round((sum - min - max) / 3);
  }
  if (n !== 3) return DNF_V;
  let sum = 0;
  for (let i = 0; i < 3; i++) {
    if (a[i]! >= DNF_V) return DNF_V;
    sum += a[i]!;
  }
  return Math.round(sum / 3);
}

/** Sampler over a competitor's solves: cumulative recency weights. */
export function sampler(solves: number[], ages: number[]) {
  const vals = new Float64Array(solves.length);
  const cum = new Float64Array(solves.length);
  let total = 0;
  for (let i = 0; i < solves.length; i++) {
    vals[i] = toSim(solves[i]!);
    total += Math.pow(0.5, (ages[i] ?? 0) / HALF_LIFE_DAYS);
    cum[i] = total;
  }
  return (u: number) => {
    if (vals.length === 0) return DNF_V;
    const x = u * total;
    let lo = 0, hi = cum.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (cum[mid]! > x) hi = mid;
      else lo = mid + 1;
    }
    return vals[lo]!;
  };
}

/**
 * Runs `sims` simulations of a round. Ineligible competitors are not
 * simulated at all (they can't win and don't affect who wins).
 */
export function simulate(inputs: ModelInput[], fmt: Format, sims: number, seed: number): SimResult {
  const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();
  const n = fmt.n;
  const who = inputs.filter((c) => c.eligible);
  const m = who.length;
  const draw = who.map((c) => sampler(c.solves, c.ages));
  const fixed = who.map((c) => {
    const f = new Float64Array(n).fill(NaN);
    c.fixed.forEach((v, i) => {
      if (i < n && v !== null && v !== 0) f[i] = toSim(v);
    });
    return f;
  });
  const wins = new Float64Array(m);
  const main = who.map(() => new Float64Array(sims));
  const prHits = new Float64Array(m);
  const r = rngOf(seed);
  const a = new Float64Array(n);
  const keyMain = new Float64Array(m);
  const keyTie = new Float64Array(m);
  const cut = fmt.cutoff;

  for (let s = 0; s < sims; s++) {
    for (let k = 0; k < m; k++) {
      const f = fixed[k]!;
      const d = draw[k]!;
      let best = DNF_V;
      for (let i = 0; i < n; i++) {
        const u = r(); // always drawn: common random numbers across scenarios
        const v = f[i]! === f[i]! ? f[i]! : d(u);
        a[i] = v;
        if (v < best) best = v;
      }
      let done = n;
      if (cut && cut.attempts < n) {
        let made = false;
        for (let i = 0; i < cut.attempts; i++) if (a[i]! < cut.limit) made = true;
        if (!made) {
          done = cut.attempts;
          best = DNF_V;
          for (let i = 0; i < done; i++) if (a[i]! < best) best = a[i]!;
        }
      }
      const avg = done === n ? averageOf(a, n, fmt.kind) : DNF_V;
      // No average at all (missed cutoff) ranks below any average, then by single.
      if (fmt.sortBy === "average") {
        keyMain[k] = avg;
        keyTie[k] = best;
      } else {
        keyMain[k] = best;
        keyTie[k] = avg;
      }
      main[k]![s] = keyMain[k]!;
      const pr = who[k]!.pr;
      if (pr && keyMain[k]! < pr) prHits[k]!++;
    }
    // Winner(s): best main key, then tiebreak; exact ties split the win.
    let bm = Infinity, bt = Infinity, count = 0;
    for (let k = 0; k < m; k++) {
      const km = keyMain[k]!, kt = keyTie[k]!;
      if (km < bm || (km === bm && kt < bt)) {
        bm = km;
        bt = kt;
        count = 1;
      } else if (km === bm && kt === bt) count++;
    }
    if (bm >= DNF_V && bt >= DNF_V) continue; // nobody got a result
    for (let k = 0; k < m; k++) if (keyMain[k] === bm && keyTie[k] === bt) wins[k]! += 1 / count;
  }

  const byRid = new Map(who.map((c, k) => [c.rid, k]));
  const out: SimResult = { rids: [], win: [], q10: [], q50: [], q90: [], prChance: [], sims, ms: 0 };
  for (const c of inputs) {
    out.rids.push(c.rid);
    const k = byRid.get(c.rid);
    if (k === undefined) {
      out.win.push(NaN);
      out.q10.push(NaN);
      out.q50.push(NaN);
      out.q90.push(NaN);
      out.prChance.push(NaN);
      continue;
    }
    out.win.push(sims ? wins[k]! / sims : 0);
    if (sims) {
      const sorted = Float64Array.from(main[k]!).sort();
      const at = (f: number) => sorted[Math.min(sorted.length - 1, Math.floor(f * (sorted.length - 1)))]!;
      out.q10.push(at(0.1));
      out.q50.push(at(0.5));
      out.q90.push(at(0.9));
    } else {
      out.q10.push(NaN);
      out.q50.push(NaN);
      out.q90.push(NaN);
    }
    out.prChance.push(who[k]!.pr && sims ? prHits[k]! / sims : NaN);
  }
  out.ms = (typeof performance !== "undefined" ? performance.now() : Date.now()) - t0;
  return out;
}
