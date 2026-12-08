// Watches championship finals on WCA Live and records the order attempts come
// in, so the dashboard's win-chance line shows the final as it happened.
//
// - Every minute, the cron trigger reads the list of competitions with a
//   dashboard (published with the site) and wakes the watcher of any that is on.
// - One Durable Object per competition polls its open finals: every 5 s while
//   one is being entered, otherwise once a minute. It keeps watching a final
//   for a few hours after it finishes, to catch penalties added late.
// - GET /order/<comp> returns what it recorded; GET /health how it's doing.
//   Nothing can be written from outside.

import { DurableObject } from "cloudflare:workers";
import { observe, type OrderEvent, type OrderFeed, type RoundLog } from "../../src/oc/order";

interface Env {
  WATCHER: DurableObjectNamespace<Watcher>;
  SITE: string;
  LIVE_API: string;
  /** For local testing: wake this competition without reading the site's list. */
  TEST_COMP?: string;
}

interface Comp {
  competition: string;
  name: string;
  startDate: string;
  days: number;
  liveId: string | null;
}

interface Summary {
  id: string;
  event: string;
  number: number;
  of: number;
  open: boolean;
  finished: boolean;
  active: boolean;
}

interface Stored extends RoundLog {
  finishedAt: number | null;
  last: Record<string, number[]>;
}

const LOG_ONLY = new Set(["444bf", "555bf", "333mbf", "333fm"]);
const FAST = 5_000;
const SLOW = 60_000;
/** Keep watching a finished final this long, for late penalties. */
const GRACE = 6 * 3600_000;
const DAY = 86_400_000;

const ROUNDS_Q = `query($id: ID!) { competition(id: $id) { competitionEvents { event { id }
  rounds { id number open finished active } } } }`;
const ROUND_Q = `query($id: ID!) { round(id: $id) { id finished
  results { enteredAt attempts { result } person { registrantId } } } }`;
const FIND_Q = `query($f: String) { competitions(filter: $f, limit: 20) { id wcaId } }`;

/** On, or within a day and a half of either end (covers every time zone). */
function inWindow(c: Comp, now: number): boolean {
  const start = Date.parse(`${c.startDate}T00:00:00Z`);
  return now > start - 1.5 * DAY && now < start + (c.days + 1.5) * DAY;
}

const COMP_RE = /^[A-Za-z0-9]{3,64}$/;

function json(body: unknown, status = 200, cache = "no-store"): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json",
      "access-control-allow-origin": "*",
      "cache-control": cache,
    },
  });
}

async function manifest(env: Env): Promise<Comp[]> {
  if (env.TEST_COMP) {
    const r = await fetch(`${env.SITE}oc-data/${env.TEST_COMP}/index.json`);
    const s = (await r.json()) as Comp;
    return [{ ...s, startDate: new Date().toISOString().slice(0, 10) }];
  }
  const r = await fetch(`${env.SITE}oc-data/competitions.json`, { cf: { cacheTtl: 300 } });
  if (!r.ok) throw new Error(`competitions.json: HTTP ${r.status}`);
  return (await r.json()) as Comp[];
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (req.method === "OPTIONS") return json(null);
    if (req.method !== "GET") return json({ error: "read only" }, 405);
    const m = /^\/order\/([^/]+)$/.exec(url.pathname);
    if (m && COMP_RE.test(m[1]!)) {
      const feed = await env.WATCHER.get(env.WATCHER.idFromName(m[1]!)).feed(m[1]!);
      return json(feed, 200, "public, max-age=5");
    }
    if (url.pathname === "/health") {
      const comps = (await manifest(env).catch(() => [])).filter((c) => inWindow(c, Date.now()));
      const out: Record<string, unknown> = {};
      for (const c of comps) out[c.competition] = await env.WATCHER.get(env.WATCHER.idFromName(c.competition)).health();
      return json({ now: new Date().toISOString(), watching: out });
    }
    return json({ error: "not found" }, 404);
  },

  async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext) {
    const now = Date.now();
    for (const c of await manifest(env))
      if (COMP_RE.test(c.competition) && inWindow(c, now)) ctx.waitUntil(env.WATCHER.get(env.WATCHER.idFromName(c.competition)).wake(c));
  },
};

export class Watcher extends DurableObject<Env> {
  // Kept in memory only (lost if the object is moved, which just means a re-poll).
  private polledAt = new Map<string, number>();
  private listAt = 0;
  private list: Summary[] = [];
  private lastPoll = 0;
  private lastError: string | null = null;

  /** Starts the polling loop if it isn't running. */
  async wake(c: Comp) {
    await this.ctx.storage.put("comp", c);
    if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(Date.now());
  }

  async feed(comp: string): Promise<OrderFeed> {
    const rounds: Record<string, RoundLog> = {};
    for (const [key, r] of await this.ctx.storage.list<Stored>({ prefix: "r:" }))
      rounds[key.slice(2)] = { event: r.event, number: r.number, finished: r.finished, events: r.events };
    return { comp, updatedAt: this.lastPoll || ((await this.ctx.storage.get<number>("updatedAt")) ?? 0), rounds };
  }

  async health() {
    const alarm = await this.ctx.storage.getAlarm();
    return {
      liveId: (await this.ctx.storage.get<string>("liveId")) ?? null,
      lastPoll: this.lastPoll ? new Date(this.lastPoll).toISOString() : null,
      nextPoll: alarm ? new Date(alarm).toISOString() : null,
      openFinals: this.list.filter((s) => s.open && s.number === s.of && !LOG_ONLY.has(s.event)).map((s) => `${s.event}${s.finished ? " (finished)" : s.active ? " (live)" : ""}`),
      lastError: this.lastError,
    };
  }

  async alarm() {
    const st = this.ctx.storage;
    const c = await st.get<Comp>("comp");
    if (!c) return;
    const now = Date.now();
    let next = SLOW;
    let keepGoing = inWindow(c, now);
    try {
      const liveId = c.liveId ?? (await st.get<string>("liveId")) ?? (await this.findLiveId(c));
      if (liveId) {
        await st.put("liveId", liveId);
        if (now - this.listAt > SLOW - 5_000) {
          this.list = await this.fetchList(liveId);
          this.listAt = now;
        }
        const due: Summary[] = [];
        for (const s of this.list) {
          if (s.number !== s.of || !s.open || LOG_ONLY.has(s.event)) continue;
          const stored = await st.get<Stored>(`r:${s.id}`);
          const since = now - (this.polledAt.get(s.id) ?? 0);
          const started = !!stored && Object.keys(stored.last).length > 0;
          const lastEvent = stored?.events.at(-1)?.[3] ?? 0;
          if (!s.finished) {
            // Being entered: every poll (WCA Live's "active" goes off ~15 min
            // after the last entry; a final never marked finished drops to
            // once a minute after half an hour without changes). Open but
            // waiting: once a minute.
            const live = s.active || (started && now - lastEvent < 30 * 60_000);
            if (live) next = FAST;
            if (live || since > SLOW - 5_000) due.push(s);
            if (started) keepGoing = true;
          } else if (!stored?.finishedAt || now - stored.finishedAt < GRACE) {
            keepGoing = true;
            if (since > SLOW - 5_000) due.push(s);
          }
        }
        for (let i = 0; i < due.length; i += 4) {
          const started = await Promise.all(due.slice(i, i + 4).map((s) => this.pollRound(s, now)));
          // A final whose first attempts just appeared: poll fast from now on.
          if (started.some(Boolean)) next = FAST;
        }
        this.lastPoll = now;
        this.lastError = null;
      }
    } catch (e) {
      this.lastError = `${new Date(now).toISOString()} ${(e as Error).message}`;
      keepGoing = true;
    }
    if (keepGoing) await st.setAlarm(Date.now() + next);
  }

  /** Polls one final; true if it has attempts and isn't finished. */
  private async pollRound(s: Summary, now: number): Promise<boolean> {
    const st = this.ctx.storage;
    const d = await this.gql<{ round: { finished: boolean; results: { enteredAt: string | null; attempts: { result: number }[]; person: { registrantId: number } }[] } }>(
      ROUND_Q,
      { id: s.id },
    );
    this.polledAt.set(s.id, now);
    const stored = await st.get<Stored>(`r:${s.id}`);
    const results = d.round.results.map((r) => ({ rid: r.person.registrantId, attempts: r.attempts.map((a) => a.result), enteredAt: r.enteredAt }));
    const { events, last } = observe(stored?.last ?? {}, results, now, !stored);
    const finished = d.round.finished;
    const finishedAt = finished ? (stored?.finishedAt ?? now) : null;
    // Only write when something changed (writes count against the free plan).
    if (!stored || events.length || finished !== stored.finished) {
      const all: OrderEvent[] = [...(stored?.events ?? []), ...events];
      await st.put(`r:${s.id}`, { event: s.event, number: s.number, finished, finishedAt, last, events: all } satisfies Stored);
      await st.put("updatedAt", now);
    }
    return !finished && Object.keys(last).length > 0;
  }

  private async fetchList(liveId: string): Promise<Summary[]> {
    const d = await this.gql<{ competition: { competitionEvents: { event: { id: string }; rounds: { id: string; number: number; open: boolean; finished: boolean; active: boolean }[] }[] } }>(
      ROUNDS_Q,
      { id: liveId },
    );
    return d.competition.competitionEvents.flatMap((ce) => {
      const of = Math.max(...ce.rounds.map((r) => r.number));
      return ce.rounds.map((r) => ({ id: r.id, event: ce.event.id, number: r.number, of, open: r.open, finished: r.finished, active: !!r.active }));
    });
  }

  private async findLiveId(c: Comp): Promise<string | null> {
    const d = await this.gql<{ competitions: { id: string; wcaId: string }[] }>(FIND_Q, { f: c.name.replace(/\s+\d{4}$/, "") });
    return d.competitions.find((x) => x.wcaId === c.competition)?.id ?? null;
  }

  private async gql<T>(query: string, variables: Record<string, unknown>): Promise<T> {
    const res = await fetch(this.env.LIVE_API, {
      method: "POST",
      headers: { "content-type": "application/json", "user-agent": "oc-order-watcher" },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`WCA Live HTTP ${res.status}`);
    const j = (await res.json()) as { data?: T; errors?: { message: string }[] };
    if (j.errors?.length) throw new Error(j.errors[0]!.message);
    return j.data as T;
  }
}
