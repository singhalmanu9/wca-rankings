// Snapshot files from pipeline/oc-snapshot.ts and the per-event model the
// dashboard tabs share: psych sheet, chalk or real finalists, and the inputs
// for the simulation.

import { formatOf, FEW_SOLVES, type Format, type ModelInput } from "./model";
import type { LiveResult, LiveRound } from "./live";

export interface Person {
  rid: number;
  id: string | null;
  name: string;
  country: string;
  photo: string | null;
  events: string[];
}

export interface RoundInfo {
  id: string;
  format: string;
  advance: { type: string; level: number } | null;
  cutoff: { numberOfAttempts: number; attemptResult: number } | null;
}

export interface Champion {
  year: number;
  comp: string;
  compName: string;
  id: string;
  name: string;
  country: string;
  result: number;
  kind: "single" | "average";
}

export interface HistoryInfo {
  /** One per championship (host's continent, host country...): champions newest first, and the defending one's photo. */
  columns: { type: string; label: string; champions: Champion[]; photo: string | null }[];
}

export interface RecordCell {
  value: number;
  holders: { id: string; name: string; country: string; photo?: string | null }[];
}

/** Records as of the day before the competition, for a continent or country represented there. */
export interface RecordRow {
  key: string;
  name: string;
  type: "continent" | "country";
  single: RecordCell | null;
  average: RecordCell | null;
}

export interface Snapshot {
  competition: string;
  name: string;
  startDate: string;
  days: number;
  timezone: string;
  day0Iso: string;
  liveId: string | null;
  builtAt: string;
  config: { eligible: string; title: string; recordTag: string; events: string[] };
  eligibleCountries: string[];
  rounds: Record<string, RoundInfo[]>;
  schedule: { code: string; start: string; end: string; room: string }[];
  people: Person[];
  history: Record<string, HistoryInfo>;
  records: Record<string, RecordRow[]>;
  /** Continent of each country represented, for continental records set here. */
  countryContinents: Record<string, string>;
  /** Region whose record holders get the cards on the Records tab. */
  recordRegion: string;
}

export interface EventEntry {
  rid: number;
  prs?: number;
  pra?: number;
  stars?: { tier: "world" | "continent" | "national"; n: number };
  solves: number[];
  ages: number[];
}

export interface EventFile {
  event: string;
  competitors: EventEntry[];
}

export interface Notes {
  /** Keyed by WCA ID (or name for newcomers). */
  [key: string]: { general?: string[]; events?: Record<string, string[]> };
}

export const MAX_FACTS = 3;

/**
 * The facts a profile card shows for an event: up to 3 of the event's facts,
 * topped up with general ones, general first. Blank entries are skipped, so a
 * competitor with few or no facts just gets a shorter list (or none).
 */
export function pickFacts(note: Notes[string] | undefined, event: string): string[] {
  const clean = (xs?: string[]) => (xs ?? []).map((x) => x.trim()).filter(Boolean);
  const ev = clean(note?.events?.[event]).slice(0, MAX_FACTS);
  return [...clean(note?.general).slice(0, MAX_FACTS - ev.length), ...ev];
}

const base = () => `${import.meta.env.BASE_URL}oc-data/`;
async function getJson<T>(path: string): Promise<T> {
  const res = await fetch(base() + path);
  // A missing file can come back as the site's HTML page (status 200), not a 404.
  if (!res.ok || !(res.headers.get("content-type") ?? "").includes("json")) throw new Missing(path);
  return res.json() as Promise<T>;
}
class Missing extends Error {
  constructor(path: string) {
    super(`${path} not found`);
  }
}
export const loadSnapshot = (comp: string) =>
  getJson<Snapshot>(`${comp}/index.json`).catch((e) => {
    throw e instanceof Missing ? new Error(`there's no dashboard data for ${comp}. Check the competition ID in the address.`) : e;
  });
const eventCache = new Map<string, Promise<EventFile>>();
export function loadEvent(comp: string, event: string): Promise<EventFile> {
  const key = `${comp}/${event}`;
  if (!eventCache.has(key)) eventCache.set(key, getJson<EventFile>(`${key}.json`));
  return eventCache.get(key)!;
}
export const loadNotes = (comp: string) => getJson<Notes>(`${comp}/notes.json`).catch(() => ({}) as Notes);

export interface Finalist {
  rid: number;
  name: string;
  country: string;
  wcaId: string | null;
  photo: string | null;
  eligible: boolean;
  /** Psych sheet position. */
  psych: number;
  /** Seed coming into the final: previous-round rank, or psych position for one-round events. */
  seed: number;
  prs?: number;
  pra?: number;
  /** PR the format ranks by (average, or single for best-of events). */
  pr?: number;
  stars?: EventEntry["stars"];
  solves: number[];
  ages: number[];
  /** Solves in the model, after earlier rounds here joined. */
  nSolves: number;
  few: boolean;
  /** Entered final attempts (real finalists only). */
  attempts: number[];
  live?: LiveResult;
  /** Earlier rounds here. */
  earlier: { round: number; of: number; average: number; best: number; ranking: number | null; attempts: number[] }[];
}

export interface EventModel {
  event: string;
  format: Format;
  finalNumber: number;
  roundCount: number;
  finalSize: number;
  chalk: Finalist[];
  real: Finalist[] | null;
  finalRound: LiveRound | null;
  psych: { rid: number; pos: number }[];
}

const MAX_FINAL = 20;
const SOLVE_WINDOW = 100;

/** Psych sheet: by PR average (PR single for single-ranked formats), the other breaking ties. */
export function psychSheet(entries: EventEntry[], sortBy: "average" | "single"): EventEntry[] {
  const inf = (v?: number) => (v && v > 0 ? v : Infinity);
  return [...entries].sort((a, b) =>
    sortBy === "average"
      ? inf(a.pra) - inf(b.pra) || inf(a.prs) - inf(b.prs) || a.rid - b.rid
      : inf(a.prs) - inf(b.prs) || inf(a.pra) - inf(b.pra) || a.rid - b.rid,
  );
}

export function buildEventModel(snap: Snapshot, ev: EventFile, liveRounds: LiveRound[]): EventModel {
  const rounds = snap.rounds[ev.event] ?? [];
  const roundCount = rounds.length;
  const finalInfo = rounds[roundCount - 1]!;
  const format = formatOf(finalInfo.format, finalInfo.cutoff);
  const people = new Map(snap.people.map((p) => [p.rid, p]));
  const eligible = new Set(snap.eligibleCountries);
  const sheet = psychSheet(ev.competitors, format.sortBy);
  const psych = sheet.map((e, i) => ({ rid: e.rid, pos: i + 1 }));
  const psychPos = new Map(psych.map((p) => [p.rid, p.pos]));
  const byRid = new Map(ev.competitors.map((e) => [e.rid, e]));

  // Final size: the previous round's advancement, at most 20.
  let finalSize = Math.min(MAX_FINAL, sheet.length);
  if (roundCount > 1) {
    const adv = rounds[roundCount - 2]!.advance;
    if (adv?.type === "ranking") finalSize = Math.min(MAX_FINAL, adv.level);
    else if (adv?.type === "percent") finalSize = Math.min(MAX_FINAL, Math.floor((sheet.length * adv.level) / 100));
  }

  const byNumber = new Map(liveRounds.map((r) => [r.number, r]));
  const finalRound = byNumber.get(roundCount) ?? null;
  const prevRound = roundCount > 1 ? byNumber.get(roundCount - 1) : undefined;

  const earlierOf = (rid: number) =>
    liveRounds
      .filter((r) => r.number < roundCount)
      .sort((a, b) => a.number - b.number)
      .flatMap((r) => {
        const x = r.results.find((y) => y.rid === rid);
        return x && x.attempts.some((v) => v !== 0)
          ? [{ round: r.number, of: r.of, average: x.average, best: x.best, ranking: x.ranking, attempts: x.attempts }]
          : [];
      });

  const make = (rid: number, seed: number, live?: LiveResult): Finalist => {
    const p = people.get(rid);
    const e = byRid.get(rid);
    const earlier = earlierOf(rid);
    // Earlier rounds here join the window as the newest solves (age 0).
    const extra = earlier.flatMap((r) => r.attempts.filter((v) => v !== 0 && v !== -2));
    const solves = [...(e?.solves ?? []), ...extra].slice(-SOLVE_WINDOW);
    const ages = [...(e?.ages ?? []), ...extra.map(() => 0)].slice(-SOLVE_WINDOW);
    const pr = format.sortBy === "average" ? e?.pra : e?.prs;
    return {
      rid,
      name: p?.name ?? live?.name ?? `#${rid}`,
      country: p?.country ?? live?.iso2 ?? "",
      wcaId: p?.id ?? live?.wcaId ?? null,
      photo: p?.photo ?? null,
      eligible: eligible.has(p?.country ?? live?.iso2 ?? ""),
      psych: psychPos.get(rid) ?? sheet.length + 1,
      seed,
      prs: e?.prs,
      pra: e?.pra,
      pr,
      stars: e?.stars,
      solves,
      ages,
      nSolves: solves.length,
      few: solves.length < FEW_SOLVES,
      attempts: live?.attempts ?? [],
      live,
      earlier,
    };
  };

  const chalk = sheet.slice(0, finalSize).map((e, i) => make(e.rid, i + 1));
  let real: Finalist[] | null = null;
  if (finalRound && finalRound.results.length > 0) {
    const prevRank = new Map(prevRound?.results.map((x) => [x.rid, x.ranking ?? 999]) ?? []);
    real = finalRound.results
      // Incoming seed: rank in the previous round, else psych sheet position.
      .map((x) => make(x.rid, prevRank.get(x.rid) ?? psychPos.get(x.rid) ?? 999, x))
      .sort((a, b) => a.seed - b.seed);
  } else if (prevRound && prevRound.numResults > 0 && prevRound.numEntered >= prevRound.numResults) {
    // Previous round complete but the final not opened yet: WCA Live's advancing
    // flags are settled once every result is in, so the finalists are known.
    const adv = prevRound.results.filter((x) => x.advancing);
    if (adv.length > 0)
      real = adv
        .map((x) => make(x.rid, x.ranking ?? psychPos.get(x.rid) ?? 999))
        .sort((a, b) => a.seed - b.seed);
  }
  return { event: ev.event, format, finalNumber: roundCount, roundCount, finalSize, chalk, real, finalRound, psych };
}

/**
 * Simulation inputs for these finalists, with attempts truncated to `upTo`
 * (a number for everyone, or per competitor, missing = none; all if omitted).
 */
/**
 * Model inputs with each finalist's entered attempts fixed. `upTo` limits
 * them: a count for everyone, a count per finalist, or the values themselves
 * per finalist (attempts as they stood at some point in the final).
 */
export function modelInputs(fs: Finalist[], upTo?: number | Map<number, number | number[]>, whatIf?: Map<number, (number | null)[]>): ModelInput[] {
  return fs.map((f) => {
    const entered = f.attempts.filter((v) => v !== 0);
    const cap = upTo instanceof Map ? upTo.get(f.rid) ?? 0 : upTo;
    const fixed: (number | null)[] = Array.isArray(cap) ? cap.filter((v) => v !== undefined && v !== 0) : cap === undefined ? [...entered] : entered.slice(0, cap);
    const wi = whatIf?.get(f.rid);
    if (wi) wi.forEach((v, i) => v !== null && v !== undefined && fixed[i] === undefined && (fixed[i] = v));
    for (let i = 0; i < fixed.length; i++) if (fixed[i] === undefined) fixed[i] = null;
    return { rid: f.rid, eligible: f.eligible && f.nSolves > 0, solves: f.solves, ages: f.ages, fixed, pr: f.pr };
  });
}
