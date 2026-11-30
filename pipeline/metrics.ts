// Ranking systems. Each metric turns one competitor's chronological history in
// one event into a single sortable value (or null when they don't qualify).
// To add a ranking system, add an entry to METRICS; the build and the site pick
// it up automatically.

import {
  BEST_SINGLE_ROUND_EVENTS,
  DNF,
  DNS,
  HIGH_DNF_EVENTS,
  averageNatural,
  formatAverage,
  formatNatural,
  formatSingle,
  naturalSortKey,
  singleNatural,
  type EventInfo,
} from "./units.ts";

export interface Round {
  /** Competition start date, as days since 1970-01-01 (UTC). */
  day: number;
  /** Index of the competition, resolved to an id/name by the build. */
  comp: number;
  /** Order of the round within its competition (round_types.rank). */
  roundRank: number;
  /** formats.id: "1", "2", "3", "5", "a", "m", "h". */
  format: string;
  best: number;
  average: number;
  /** Raw attempt values in attempt order (may include DNF -1, DNS -2, 0 = not done). */
  attempts: number[];
}

export interface MetricContext {
  /** Day of the export: "now" for every recency window. */
  today: number;
  /** Start day of the most recent World Championship on or before today. */
  lastWorldsDay: number;
  /** January 1 of the current year (the year of the export), for year-to-date metrics. */
  yearStartDay: number;
}

export interface MetricValue {
  /** Lower is better. Ties share a rank. */
  sort: number;
  display: string;
  /** Short extra detail shown next to the value (sample size, accuracy...). */
  note?: string;
  /** Where and when the result was set, for single-result metrics like PRs. */
  at?: { comp: number; day: number };
}

/** Drawer groups on the site, in display order. Columns follow METRICS order. */
export const CATEGORIES = [
  { key: "worlds", label: "Since Worlds" },
  { key: "peaks", label: "Recent peaks" },
  { key: "form", label: "Form and consistency" },
  { key: "improvement", label: "Recent improvement" },
  { key: "records", label: "All-time records" },
] as const;
export type CategoryKey = (typeof CATEGORIES)[number]["key"];

export interface Metric {
  key: string;
  /** Column header. "{year}" is replaced with the export's year. */
  label: string;
  category: CategoryKey;
  /**
   * Only rank people placed in the top `top` worldwide (ties included) by
   * another metric of the same event, e.g. the current PR.
   */
  qualifier?: { metric(ev: EventInfo): string; top: number };
  /** False when "best in region" tags (WR, NR...) make no sense for this metric. */
  records?: boolean;
  /** One line for the generated graphic. */
  blurb: string;
  /** One-paragraph explanation shown on the site. */
  description: string;
  applies(ev: EventInfo): boolean;
  compute(rounds: readonly Round[], ev: EventInfo, ctx: MetricContext): MetricValue | null;
}

// ---- Tunable parameters ----------------------------------------------------

export const RECENT_WINDOW_DAYS = 365;
/** Shorter peak windows: about 1, 3 and 6 months. */
export const PEAK_WINDOWS = [
  { months: 1, days: 30 },
  { months: 3, days: 91 },
  { months: 6, days: 182 },
] as const;
export const DECAY_HALF_LIFE_DAYS = 365.25 / 4;
export const DECAY_MIN_ROUNDS = 3;
export const DECAY_REQUIRE_WITHIN_DAYS = 365;
/** Sustained average: last 100 attempts, or 50 for events with few attempts per competitor. */
export const SUSTAINED_ATTEMPTS = 100;
export const SUSTAINED_ATTEMPTS_SHORT = 50;
export const SUSTAINED_SHORT_EVENTS = new Set(["333fm", "444bf", "555bf", "333mbf", "666", "777"]);
/** Fraction dropped from each end of the trimmed sustained average (rounded up). */
export const SUSTAINED_TRIM_FRACTION = 0.05;
/** Year-to-date improvement only ranks the current top this many by PR, worldwide. */
export const IMPROVEMENT_TOP = 200;
export const LAST_ROUNDS = 10;
/** Window length of Peak Mo5R since Worlds. */
export const MO5R_ROUNDS = 5;
/** Rolling metrics only rank people who competed in the event this recently. */
export const ACTIVE_WITHIN_DAYS = 730;

// ---- Shared helpers --------------------------------------------------------

const hasAverage = (ev: EventInfo) => ev.format !== "multi";
const AVERAGE_FORMATS = new Set(["a", "m"]);

/** The earliest round with the lowest positive value of `pick`, on or after `fromDay`. */
function bestRound(rounds: readonly Round[], fromDay: number, pick: (r: Round) => number): Round | null {
  let best: Round | null = null;
  for (const r of rounds) {
    const v = pick(r);
    if (r.day >= fromDay && v > 0 && (!best || v < pick(best))) best = r;
  }
  return best;
}

function bestSingle(rounds: readonly Round[], ev: EventInfo, fromDay: number): MetricValue | null {
  const r = bestRound(rounds, fromDay, (x) => x.best);
  if (!r) return null;
  // Raw values sort correctly for every format, including multi-blind encoding.
  return { sort: r.best, display: formatSingle(ev, r.best), at: { comp: r.comp, day: r.day } };
}

function bestAverage(rounds: readonly Round[], ev: EventInfo, fromDay: number): MetricValue | null {
  const r = bestRound(rounds, fromDay, (x) => x.average);
  if (!r) return null;
  return { sort: averageNatural(ev, r.average), display: formatAverage(ev, r.average), at: { comp: r.comp, day: r.day } };
}

export type RoundOutcome = { kind: "success"; natural: number; day: number } | { kind: "fail"; day: number };

/**
 * The single value a round contributes to round-based metrics, or null when
 * the round doesn't count at all. Average-based events use the round average
 * (a missed cutoff or DNF average counts as a failed round; best-of rounds are
 * skipped); blindfolded events use the round's best single.
 */
export function roundOutcome(r: Round, ev: EventInfo): RoundOutcome | null {
  if (BEST_SINGLE_ROUND_EVENTS.has(ev.id)) {
    if (r.best > 0) return { kind: "success", natural: singleNatural(ev, r.best), day: r.day };
    if (r.best === DNF) return { kind: "fail", day: r.day };
    return null; // DNS or nothing recorded
  }
  if (!AVERAGE_FORMATS.has(r.format)) return null;
  if (r.average > 0) return { kind: "success", natural: averageNatural(ev, r.average), day: r.day };
  if (r.average === DNS || r.attempts.every((a) => a === DNS || a === 0)) return null; // never competed
  return { kind: "fail", day: r.day };
}

function latestDay(rounds: readonly Round[]): number {
  return rounds.length === 0 ? -Infinity : rounds[rounds.length - 1]!.day;
}

/** The last 100 (or 50) attempts, newest first, never counting DNS; null when there aren't enough or they're stale. */
function sustainedAttempts(rounds: readonly Round[], ev: EventInfo, ctx: MetricContext): number[] | null {
  if (latestDay(rounds) < ctx.today - ACTIVE_WITHIN_DAYS) return null;
  const want = SUSTAINED_SHORT_EVENTS.has(ev.id) ? SUSTAINED_ATTEMPTS_SHORT : SUSTAINED_ATTEMPTS;
  const attempts: number[] = [];
  for (let i = rounds.length - 1; i >= 0 && attempts.length < want; i--) {
    const a = rounds[i]!.attempts;
    for (let j = a.length - 1; j >= 0 && attempts.length < want; j--) {
      const v = a[j]!;
      if (v > 0 || v === DNF) attempts.push(v);
    }
  }
  return attempts.length < want ? null : attempts;
}

/** Improvement is measured on the PR the event is ranked by: single for blindfolded events, average otherwise. */
export const improvementBasis = (ev: EventInfo): "single" | "average" =>
  BEST_SINGLE_ROUND_EVENTS.has(ev.id) ? "single" : "average";

function peakPair(months: number, days: number): Metric[] {
  const span = months === 1 ? "month" : `${months} months`;
  return [
    {
      key: `peak${months}mSingle`,
      label: `${months}-month peak single`,
      category: "peaks",
      blurb: `Best single in the last ${span}`,
      description: `Best single at competitions that started in the last ${span} (${days} days).`,
      applies: () => true,
      compute: (rounds, ev, ctx) => bestSingle(rounds, ev, ctx.today - days),
    },
    {
      key: `peak${months}mAverage`,
      label: `${months}-month peak average`,
      category: "peaks",
      blurb: `Best average in the last ${span}`,
      description: `Best average at competitions that started in the last ${span} (${days} days).`,
      applies: hasAverage,
      compute: (rounds, ev, ctx) => bestAverage(rounds, ev, ctx.today - days),
    },
  ];
}

// ---- The ranking systems ---------------------------------------------------

export const METRICS: Metric[] = [
  {
    key: "worldsSingle",
    label: "Peak single since Worlds",
    category: "worlds",
    blurb: "Best single since the last World Championship",
    description:
      "Best single at competitions starting on or after the most recent WCA World Championship (that championship included).",
    applies: () => true,
    compute: (rounds, ev, ctx) => bestSingle(rounds, ev, ctx.lastWorldsDay),
  },
  {
    key: "worldsAverage",
    label: "Peak average since Worlds",
    category: "worlds",
    blurb: "Best average or mean since the last World Championship",
    description:
      "Best average at competitions starting on or after the most recent WCA World Championship (that championship included).",
    applies: hasAverage,
    compute: (rounds, ev, ctx) => bestAverage(rounds, ev, ctx.lastWorldsDay),
  },
  {
    key: "peakMo5r",
    label: "Peak Mo5R since Worlds",
    category: "worlds",
    blurb: "Best mean of 5 rounds in a row since Worlds; a DNF round breaks the run",
    description:
      "Best mean of 5 consecutive rounds since the most recent World Championship (the round average; the best single for blindfolded events; best-of rounds of other events are skipped). " +
      "A DNF round or missed cutoff makes every window it's in a DNF. Hover the value for the competition where the best window ended.",
    applies: () => true,
    compute(rounds, ev, ctx) {
      const window: { natural: number | null; r: Round }[] = [];
      let best: { mean: number; end: Round } | null = null;
      for (const r of rounds) {
        if (r.day < ctx.lastWorldsDay) continue;
        const o = roundOutcome(r, ev);
        if (!o) continue;
        window.push({ natural: o.kind === "success" ? o.natural : null, r });
        if (window.length > MO5R_ROUNDS) window.shift();
        if (window.length < MO5R_ROUNDS || window.some((w) => w.natural === null)) continue;
        const mean = window.reduce((s, w) => s + w.natural!, 0) / MO5R_ROUNDS;
        if (!best || mean < best.mean) best = { mean, end: r };
      }
      if (!best) return null;
      return {
        sort: naturalSortKey(ev, best.mean),
        display: formatNatural(ev, best.mean),
        at: { comp: best.end.comp, day: best.end.day },
      };
    },
  },
  ...PEAK_WINDOWS.flatMap((w) => peakPair(w.months, w.days)),
  {
    key: "recentSingle",
    label: "12-month peak single",
    category: "peaks",
    blurb: "Best single in the last 12 months",
    description: "Best single at competitions that started in the last 12 months (a peak, not an average over the year).",
    applies: () => true,
    compute: (rounds, ev, ctx) => bestSingle(rounds, ev, ctx.today - RECENT_WINDOW_DAYS),
  },
  {
    key: "recentAverage",
    label: "12-month peak average",
    category: "peaks",
    blurb: "Best average in the last 12 months",
    description: "Best average at competitions that started in the last 12 months (a peak, not an average over the year).",
    applies: hasAverage,
    compute: (rounds, ev, ctx) => bestAverage(rounds, ev, ctx.today - RECENT_WINDOW_DAYS),
  },
  {
    key: "decayed",
    label: "XP weighted mean",
    category: "form",
    blurb: "Weight recent rounds exponentially more than past rounds, halving every 3 months",
    description:
      "XP = exponential. Weighted mean of every successful round result (the round average; the best single for blindfolded events), where a result's weight halves every 3 months. " +
      "DNF rounds and missed cutoffs are left out. Requires at least 3 such rounds and one in the last 12 months.",
    applies: () => true,
    compute(rounds, ev, ctx) {
      let weightSum = 0;
      let total = 0;
      let count = 0;
      let last = -Infinity;
      for (const r of rounds) {
        const o = roundOutcome(r, ev);
        if (o?.kind !== "success") continue;
        const w = Math.pow(0.5, (ctx.today - o.day) / DECAY_HALF_LIFE_DAYS);
        weightSum += w;
        total += w * o.natural;
        count++;
        last = Math.max(last, o.day);
      }
      if (count < DECAY_MIN_ROUNDS || last < ctx.today - DECAY_REQUIRE_WITHIN_DAYS) return null;
      const mean = total / weightSum;
      return { sort: naturalSortKey(ev, mean), display: formatNatural(ev, mean), note: `${count} rounds` };
    },
  },
  {
    key: "sustained",
    label: "Sustained average",
    category: "form",
    blurb: "Mean of the last 100 solves (50 for long events)",
    description:
      "Speed over a long stretch: the last 100 official attempts (last 50 for 6x6, 7x7, FMC, 4BLD, 5BLD and Multi-Blind), never counting DNS. " +
      "It's the plain mean of the successful solves among those attempts, with nothing trimmed. DNFs are left out of the mean: " +
      "for FMC and blindfolded events the accuracy is shown, for other events the number of DNFs. " +
      "Requires the full number of attempts and a result in the last 2 years.",
    applies: () => true,
    compute(rounds, ev, ctx) {
      const attempts = sustainedAttempts(rounds, ev, ctx);
      if (!attempts) return null;
      const ok = attempts.filter((v) => v > 0).map((v) => singleNatural(ev, v));
      if (ok.length === 0) return null;
      const mean = ok.reduce((sum, v) => sum + v, 0) / ok.length;
      const dnfs = attempts.length - ok.length;
      const note = HIGH_DNF_EVENTS.has(ev.id)
        ? `${Math.round((ok.length / attempts.length) * 100)}% accuracy`
        : dnfs
          ? `${dnfs} DNF`
          : undefined;
      return { sort: naturalSortKey(ev, mean), display: formatNatural(ev, mean), note };
    },
  },
  {
    key: "sustainedTrimmed",
    label: "Trimmed sustained average",
    category: "form",
    blurb: "Last 100 solves (50 for long events), best and worst 5% dropped",
    description:
      "The same last 100 official attempts as the sustained average (last 50 for 6x6 and 7x7), averaged WCA-style: " +
      "the best and worst 5% are dropped and DNFs count as the worst, so more DNFs than can be trimmed makes it a DNF. " +
      "Not offered for FMC and blindfolded events, where DNFs are too common to trim. " +
      "Requires the full number of attempts and a result in the last 2 years.",
    applies: (ev) => !HIGH_DNF_EVENTS.has(ev.id),
    compute(rounds, ev, ctx) {
      const attempts = sustainedAttempts(rounds, ev, ctx);
      if (!attempts) return null;
      const want = attempts.length;
      const trim = Math.ceil(want * SUSTAINED_TRIM_FRACTION);
      const dnfs = attempts.filter((v) => v === DNF).length;
      if (dnfs > trim) return null; // a DNF average isn't ranked
      const kept = attempts
        .map((v) => (v === DNF ? Infinity : singleNatural(ev, v)))
        .sort((a, b) => a - b)
        .slice(trim, want - trim);
      const mean = kept.reduce((sum, v) => sum + v, 0) / kept.length;
      return { sort: naturalSortKey(ev, mean), display: formatNatural(ev, mean), note: dnfs ? `${dnfs} DNF` : undefined };
    },
  },
  {
    key: "last10",
    label: "Last 10 rounds",
    category: "form",
    blurb: "Mean of the last 10 round results, irrespective of recency",
    description:
      "Plain mean of the results of the last 10 rounds (the round average; the best single for blindfolded events; best-of rounds of other events are skipped). " +
      "DNF rounds and missed cutoffs still use up one of the 10 but are left out of the mean; when that happens, the note shows how many rounds counted. " +
      "Requires 10 rounds and a result in the last 2 years.",
    applies: () => true,
    compute(rounds, ev, ctx) {
      if (latestDay(rounds) < ctx.today - ACTIVE_WITHIN_DAYS) return null;
      const outcomes: RoundOutcome[] = [];
      for (let i = rounds.length - 1; i >= 0 && outcomes.length < LAST_ROUNDS; i--) {
        const o = roundOutcome(rounds[i]!, ev);
        if (o) outcomes.push(o);
      }
      if (outcomes.length < LAST_ROUNDS) return null;
      const ok = outcomes.flatMap((o) => (o.kind === "success" ? [o.natural] : []));
      if (ok.length === 0) return null;
      const mean = ok.reduce((s, v) => s + v, 0) / ok.length;
      return { sort: naturalSortKey(ev, mean), display: formatNatural(ev, mean), note: ok.length < LAST_ROUNDS ? `${ok.length}/${LAST_ROUNDS} rounds` : undefined };
    },
  },
  {
    key: "yearImprovement",
    label: "{year} improvement",
    category: "improvement",
    blurb: "How much the PR improved this year, as a percentage (points for Multi-Blind)",
    description:
      "How much the PR dropped since January 1, as a percentage of the PR going into the year. " +
      "Uses the PR average (the PR single for blindfolded events). For Multi-Blind it is the points gained on the PR single instead of a percentage. " +
      "Only the current world top 200 by that PR are ranked, and only people who already had a PR before this year and have beaten it. " +
      "The note shows the PR going into the year and the PR now; hover the value for where the new PR was set.",
    records: false,
    qualifier: { metric: (ev) => (improvementBasis(ev) === "single" ? "prSingle" : "prAverage"), top: IMPROVEMENT_TOP },
    applies: () => true,
    compute(rounds, ev, ctx) {
      const single = improvementBasis(ev) === "single";
      const pick = single ? (r: Round) => r.best : (r: Round) => r.average;
      const natural = (v: number) => (single ? singleNatural(ev, v) : averageNatural(ev, v));
      const format = (v: number) => (single ? formatSingle(ev, v) : formatAverage(ev, v));
      let before: Round | null = null;
      for (const r of rounds) {
        if (r.day >= ctx.yearStartDay) break;
        const v = pick(r);
        if (v > 0 && (!before || v < pick(before))) before = r;
      }
      if (!before) return null;
      const now = bestRound(rounds, ctx.yearStartDay, pick);
      if (!now || pick(now) >= pick(before)) return null;
      const note = `${format(pick(before))} → ${format(pick(now))}`;
      const at = { comp: now.comp, day: now.day };
      if (ev.format === "multi") {
        // Points, not a percentage: a better time at the same points still counts, as +0.
        const gained = natural(pick(now)) - natural(pick(before));
        return { sort: -gained, display: `+${gained} pts`, note, at };
      }
      const from = natural(pick(before));
      const pct = ((from - natural(pick(now))) / from) * 100;
      return {
        sort: -pct,
        display: `${pct.toFixed(1)}%`,
        note,
        at,
      };
    },
  },
  {
    key: "prSingle",
    label: "PR single",
    category: "records",
    blurb: "All-time best single, as on the official WCA rankings",
    description: "All-time best single, exactly as on the official WCA rankings. Shown for reference.",
    applies: () => true,
    compute: (rounds, ev) => bestSingle(rounds, ev, -Infinity),
  },
  {
    key: "prAverage",
    label: "PR average",
    category: "records",
    blurb: "All-time best average, as on the official WCA rankings",
    description: "All-time best average, exactly as on the official WCA rankings. Shown for reference.",
    applies: hasAverage,
    compute: (rounds, ev) => bestAverage(rounds, ev, -Infinity),
  },
];
