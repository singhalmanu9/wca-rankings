// WCA Live client for the championship dashboard: polls the competition's
// rounds, keeps each round's results, and turns changes into results-log
// entries. Polls every 60 s, or every 15 s while a final is running.

import { formatOf, type Format } from "./model";
import { isDone, projected } from "./projection";

const DEFAULT_API = "https://live.worldcubeassociation.org/api";
/** Events whose rounds only show in the results log (no main-stage final). */
export const LOG_ONLY = new Set(["444bf", "555bf", "333mbf", "333fm"]);

const ROUNDS_Q = `query($id: ID!) { competition(id: $id) { id wcaId name
  competitionEvents { id event { id name } rounds { id number name open finished active numEnteredResults numResults } } } }`;

const ROUND_Q = `query($id: ID!) { round(id: $id) { id number name open finished active numEnteredResults numResults
  format { id numberOfAttempts sortBy } advancementCondition { level type }
  timeLimit { centiseconds cumulativeRoundWcifIds } cutoff { numberOfAttempts attemptResult }
  competitionEvent { id event { id name } rounds { id number } }
  results { id ranking best average singleRecordTag averageRecordTag advancing advancingQuestionable enteredAt
    attempts { result } person { id registrantId wcaId name country { iso2 } } } } }`;

/** Finds the competition on WCA Live by name (it appears there once imported). */
export async function findLiveId(wcaId: string, name: string, api = DEFAULT_API): Promise<string | null> {
  const res = await fetch(api, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      query: `query($f: String) { competitions(filter: $f, limit: 20) { id wcaId } }`,
      variables: { f: name.replace(/\s+\d{4}$/, "") },
    }),
  });
  const j = (await res.json()) as { data?: { competitions: { id: string; wcaId: string }[] } };
  return j.data?.competitions.find((c) => c.wcaId === wcaId)?.id ?? null;
}

export interface LiveResult {
  rid: number;
  wcaId: string | null;
  name: string;
  iso2: string;
  attempts: number[];
  best: number;
  average: number;
  ranking: number | null;
  singleTag: string | null;
  averageTag: string | null;
  advancing: boolean;
  enteredAt: string | null;
}

export interface LiveRound {
  id: string;
  event: string;
  number: number;
  /** Rounds in this event. */
  of: number;
  isFinal: boolean;
  open: boolean;
  finished: boolean;
  numEntered: number;
  numResults: number;
  format: Format;
  results: LiveResult[];
  fetchedAt: number;
  /** Latest enteredAt in the round (ms), for "latest-updated final". */
  lastEntry: number;
}

export interface LogEntry {
  key: string;
  at: number;
  event: string;
  round: number;
  of: number;
  rid: number;
  name: string;
  iso2: string;
  /** "attempt" (finals, each attempt) or "result" (a finished result). */
  kind: "attempt" | "result";
  /** Attempt number for "attempt" entries. */
  attempt?: number;
  value: number;
  attempts: number[];
  /** Projected result after this attempt (finals), or the average. */
  projected?: number | null;
  average?: number;
  best?: number;
  /** All record tags (for the records-only filter). */
  tags: string[];
  /** Record tag of the single, only on the entry showing the attempt that is the best. */
  singleTag?: string | null;
  /** Record tag of the average/mean, only once the result is complete. */
  averageTag?: string | null;
  corrected?: boolean;
  format: Format;
}

interface Summary {
  id: string;
  event: string;
  number: number;
  of: number;
  open: boolean;
  finished: boolean;
  /** WCA Live's flag for a round being entered right now (on within a minute of an entry, off ~15 min after the last). */
  active: boolean;
  numEntered: number;
}

export interface LiveState {
  rounds: Map<string, LiveRound>;
  summaries: Summary[];
  log: LogEntry[];
  updatedAt: number | null;
  error: string | null;
  errorSince: number | null;
  fast: boolean;
  loading: boolean;
}

type Listener = (s: LiveState) => void;

export class LiveStore {
  state: LiveState = { rounds: new Map(), summaries: [], log: [], updatedAt: null, error: null, errorSince: null, fast: false, loading: true };
  private listeners = new Set<Listener>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;
  private lastFull = new Map<string, number>();
  private api: string;
  private pollOverride: number | null;

  constructor(
    private liveId: string,
    opts: { api?: string; pollSeconds?: number | null } = {},
  ) {
    this.api = opts.api ?? DEFAULT_API;
    this.pollOverride = opts.pollSeconds ?? null;
  }

  subscribe(fn: Listener) {
    this.listeners.add(fn);
    fn(this.state);
    return () => this.listeners.delete(fn);
  }

  private emit(patch: Partial<LiveState>) {
    this.state = { ...this.state, ...patch };
    for (const fn of this.listeners) fn(this.state);
  }

  private onVisible = () => {
    if (!document.hidden && !this.stopped && !this.state.loading) this.refresh();
  };

  start() {
    this.stopped = false;
    if (typeof document !== "undefined") document.addEventListener("visibilitychange", this.onVisible);
    void this.tick(true);
  }

  stop() {
    this.stopped = true;
    if (typeof document !== "undefined") document.removeEventListener("visibilitychange", this.onVisible);
    if (this.timer) clearTimeout(this.timer);
  }

  /** Fetch now (e.g. the user pressed refresh). */
  refresh() {
    if (this.timer) clearTimeout(this.timer);
    void this.tick(false);
  }

  private async gql<T>(query: string, variables: Record<string, unknown>): Promise<T> {
    const res = await fetch(this.api, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const j = (await res.json()) as { data?: T; errors?: { message: string }[] };
    if (j.errors?.length) throw new Error(j.errors[0]!.message);
    return j.data as T;
  }

  private busy = false;

  private async tick(first: boolean) {
    // One poll at a time: a refresh during a poll would otherwise start a second loop.
    if (this.busy) return;
    this.busy = true;
    try {
      const d = await this.gql<any>(ROUNDS_Q, { id: this.liveId });
      const summaries: Summary[] = [];
      for (const ce of d.competition.competitionEvents) {
        const of = Math.max(...ce.rounds.map((r: any) => r.number));
        for (const r of ce.rounds)
          summaries.push({ id: r.id, event: ce.event.id, number: r.number, of, open: r.open, finished: r.finished, active: !!r.active, numEntered: r.numEnteredResults });
      }
      const now = Date.now();
      const due = summaries.filter((s) => {
        const have = this.state.rounds.get(s.id);
        if (first) return s.numEntered > 0 || (s.number === s.of && s.open);
        if (!s.open) return false;
        const since = now - (this.lastFull.get(s.id) ?? 0);
        const runningFinal = s.number === s.of && !s.finished && !LOG_ONLY.has(s.event);
        // Being entered right now: every poll. (Finals often open hours before they start.)
        if (runningFinal && s.active) return true;
        if (!have) return s.numEntered > 0 || runningFinal;
        if (have.numEntered !== s.numEntered || have.finished !== s.finished) return true;
        // Attempts can arrive without the complete-result count changing: refresh
        // live-entered rounds each minute, idle open ones every 5 minutes.
        if (s.finished) return false;
        return since > (s.active ? 60_000 : 5 * 60_000);
      });
      const rounds = new Map(this.state.rounds);
      const newLog: LogEntry[] = [];
      // A few at a time, to be gentle on WCA Live.
      for (let i = 0; i < due.length; i += 4) {
        const batch = due.slice(i, i + 4);
        const got = await Promise.all(batch.map((s) => this.gql<any>(ROUND_Q, { id: s.id })));
        got.forEach((g, j) => {
          const s = batch[j]!;
          const round = toRound(g.round, s);
          newLog.push(...diff(rounds.get(s.id), round, first));
          rounds.set(s.id, round);
          this.lastFull.set(s.id, now);
        });
      }
      // Fast as soon as a running final has any attempt (numEntered only counts complete results).
      const fast =
        summaries.some((s) => s.number === s.of && s.open && !s.finished && s.active && !LOG_ONLY.has(s.event)) ||
        [...rounds.values()].some(
          (r) => r.isFinal && r.open && !r.finished && !LOG_ONLY.has(r.event) && r.results.some((x) => x.attempts.some((v) => v !== 0)),
        );
      const log = mergeLog(this.state.log, newLog);
      this.emit({ rounds, summaries, log, updatedAt: Date.now(), error: null, errorSince: null, fast, loading: false });
    } catch (e) {
      this.emit({ error: (e as Error).message, errorSince: this.state.errorSince ?? Date.now(), loading: false });
    }
    this.busy = false;
    if (this.stopped) return;
    // A tab nobody is looking at polls every 2 minutes, and catches up when shown again.
    const hidden = typeof document !== "undefined" && document.hidden;
    const secs = this.pollOverride ?? (hidden ? 120 : this.state.fast ? 15 : 60);
    this.timer = setTimeout(() => void this.tick(false), (this.state.error ? Math.min(secs, 30) : secs) * 1000);
  }
}

function toRound(r: any, s: Summary): LiveRound {
  const format = formatOf(r.format.id, r.cutoff);
  if (r.format.sortBy === "single") format.sortBy = "single";
  const results: LiveResult[] = r.results.map((x: any) => ({
    rid: x.person.registrantId,
    wcaId: x.person.wcaId,
    name: x.person.name,
    iso2: x.person.country?.iso2 ?? "",
    attempts: x.attempts.map((a: any) => a.result),
    best: x.best,
    average: x.average,
    ranking: x.ranking,
    singleTag: x.singleRecordTag,
    averageTag: x.averageRecordTag,
    advancing: x.advancing,
    enteredAt: x.enteredAt,
  }));
  let lastEntry = 0;
  for (const x of results) if (x.enteredAt) lastEntry = Math.max(lastEntry, Date.parse(x.enteredAt));
  return {
    id: r.id,
    event: s.event,
    number: r.number,
    of: s.of,
    isFinal: r.number === s.of,
    open: r.open,
    finished: r.finished,
    numEntered: r.numEnteredResults,
    numResults: r.numResults,
    format,
    results,
    fetchedAt: Date.now(),
    lastEntry,
  };
}

function tagged(x: LiveResult, single: boolean, average: boolean) {
  const singleTag = single ? (x.singleTag ?? null) : null;
  const averageTag = average ? (x.averageTag ?? null) : null;
  return { singleTag, averageTag, tags: [...new Set([singleTag, averageTag].filter((t): t is string => !!t))] };
}

/** Log entries for what changed in a round since the last fetch. */
export function diff(prev: LiveRound | undefined, next: LiveRound, backfill: boolean): LogEntry[] {
  const out: LogEntry[] = [];
  const before = new Map(prev?.results.map((x) => [x.rid, x]));
  const perAttempt = next.isFinal && !LOG_ONLY.has(next.event);
  for (const x of next.results) {
    const old = before.get(x.rid);
    const at = x.enteredAt ? Date.parse(x.enteredAt) : next.fetchedAt;
    const base = {
      event: next.event,
      round: next.number,
      of: next.of,
      rid: x.rid,
      name: x.name,
      iso2: x.iso2,
      attempts: x.attempts,
      format: next.format,
    };
    const entered = x.attempts.filter((v) => v !== 0);
    if (entered.length === 0) continue;
    if (perAttempt) {
      const oldAtt = old?.attempts ?? [];
      const fresh = entered.filter((v, i) => oldAtt[i] !== v).length;
      // A whole result entered in one go (most rounds, and many finals) gets one
      // entry, like a non-final result; per-attempt entries only when attempts
      // arrive one at a time.
      const wholeAtOnce = fresh > 1 && isDone(x.attempts, next.format);
      if ((backfill && !prev) || wholeAtOnce) {
        // On load (or a whole result at once): one entry with the attempts so far.
        const i = entered.length - 1;
        out.push({
          ...base,
          key: `${next.id}:${x.rid}:${i}:${entered[i]}`,
          at,
          kind: isDone(x.attempts, next.format) ? "result" : "attempt",
          attempt: i + 1,
          value: isDone(x.attempts, next.format) ? (next.format.sortBy === "average" ? x.average : x.best) : entered[i]!,
          projected: projected(x.attempts, next.format),
          average: x.average,
          best: x.best,
          ...(isDone(x.attempts, next.format) ? tagged(x, true, true) : tagged(x, entered[i] === x.best, false)),
          corrected: wholeAtOnce && oldAtt.some((v) => v !== 0),
        });
        continue;
      }
      for (let i = 0; i < entered.length; i++) {
        if (oldAtt[i] === entered[i]) continue;
        const done = i === next.format.n - 1 || isDone(entered.slice(0, i + 1), next.format);
        out.push({
          ...base,
          key: `${next.id}:${x.rid}:${i}:${entered[i]}`,
          at,
          kind: "attempt",
          attempt: i + 1,
          value: entered[i]!,
          projected: projected(entered.slice(0, i + 1), next.format),
          average: done ? x.average : undefined,
          best: x.best,
          ...tagged(x, entered[i] === x.best, done),
          corrected: oldAtt[i] !== undefined && oldAtt[i] !== 0,
        });
      }
    } else {
      const doneNow = isDone(x.attempts, next.format);
      const doneBefore = old ? isDone(old.attempts, prev!.format) : false;
      const changed = old && old.attempts.join() !== x.attempts.join();
      if (!doneNow || (doneBefore && !changed)) continue;
      const main = next.format.sortBy === "average" && x.average !== 0 ? x.average : x.best;
      out.push({
        ...base,
        key: `${next.id}:${x.rid}:r:${x.attempts.join(",")}`,
        at,
        kind: "result",
        value: main,
        average: x.average,
        best: x.best,
        ...tagged(x, true, true),
        corrected: doneBefore && !!changed,
      });
    }
  }
  return out;
}

const LOG_MAX = 300;
function mergeLog(old: LogEntry[], add: LogEntry[]): LogEntry[] {
  if (add.length === 0) return old;
  const seen = new Set(old.map((e) => e.key));
  const merged = [...old, ...add.filter((e) => !seen.has(e.key))];
  merged.sort((a, b) => b.at - a.at || (b.attempt ?? 0) - (a.attempt ?? 0));
  return merged.slice(0, LOG_MAX);
}
