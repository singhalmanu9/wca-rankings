// The championship dashboard: finals projections, live odds, profiles,
// history, live projections and the live feed, for one competition.

import { Fragment, type ComponentChildren } from "preact";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { Flag } from "../flags";
import { BarChart, LineChart, SERIES, useWidth, type LinePoint } from "./charts";
import { timeline, valuesAt, type Step } from "./order";
import { useOrderFeed } from "./order-feed";
import { buildEventModel, loadEvent, loadNotes, loadSnapshot, modelInputs, pickFacts, psychSheet, type EventFile, type EventModel, type Finalist, type Notes, type Snapshot } from "./data";
import { clock, EVENT_NAMES, fmtResult, fmtTime, initials, ordinal, parseTime, pct, plainName, roundName, shortName } from "./format";
import { findLiveId, LiveStore, LOG_ONLY, type LiveRound, type LiveState, type LogEntry } from "./live";
import { DNF_V, type SimResult } from "./model";
import { attemptGap, attemptOrder, bestOf, colorSlots, isDone, possibleRange, projected, roundMarks, toPass, type AttemptRef, type OrderRow } from "./projection";
import { runSim, seedOf, timings } from "./sim-client";
import "./oc.css";

const SIMS = 10_000;
/** Samples per earlier point of the win-chance line (the latest point uses SIMS). */
const HIST_SIMS = 2_000;
const SLOW_MS = 1000;
const AUTO_KEY = "wca-rankings:oc-auto-sim";

/** Keep in step with the feed-column breakpoint in oc.css. */
const FEED_COLUMN_MIN = 1180;
type Tab = "proj" | "odds" | "prof" | "hist" | "records" | "live" | "feed";

const params = new URLSearchParams(location.search);
const URL_COMP = params.get("oc") || "OC2026";
const LIVE_API = params.get("live") || undefined;
const POLL = params.get("poll") ? Number(params.get("poll")) : null;
/** Test setup: a WCA Live id to use as is (e.g. a replayed past competition). */
const LIVE_ID = params.get("liveid");

// ---- Small shared pieces --------------------------------------------------

/** A person's name, opening their WCA profile in a new tab when they have a WCA ID. */
function PLink({ id, children }: { id?: string | null; children: ComponentChildren }) {
  if (!id) return <>{children}</>;
  return (
    <a class="plink" href={`https://www.worldcubeassociation.org/persons/${id}`} target="_blank" rel="noopener">
      {children}
    </a>
  );
}

function Name({ name, iso2, short, intl, id }: { name: string; iso2: string; short?: boolean; intl?: boolean; id?: string | null }) {
  return (
    <span class="name">
      <Flag iso2={iso2} name={iso2} />
      <PLink id={id}>{short ? <span class="sc">{shortName(name)}</span> : plainName(name)}</PLink>
      {intl && <span class="intl">Intl</span>}
    </span>
  );
}

function Arrow({ pos, seed, compact }: { pos: number; seed: number; compact?: boolean }) {
  if (pos < seed) return <span class="mv up">▲{compact ? "" : seed - pos}</span>;
  if (pos > seed) return <span class="mv down">▼{compact ? "" : pos - seed}</span>;
  return <span class="mv same">–</span>;
}

const fmtR = (v: number | undefined | null) => (v === undefined || v === null || Number.isNaN(v) ? "—" : v >= DNF_V ? "DNF" : fmtTime(v));

function useAutoSim() {
  const [auto, setAutoState] = useState(() => {
    try {
      return localStorage.getItem(AUTO_KEY) !== "off";
    } catch {
      return true;
    }
  });
  const setAuto = (v: boolean) => {
    setAutoState(v);
    try {
      localStorage.setItem(AUTO_KEY, v ? "on" : "off");
    } catch {
      // storage blocked: lasts this visit
    }
  };
  return [auto, setAuto] as const;
}

interface SimCtl {
  auto: boolean;
  /** Bumped by the Recalculate button. */
  gen: number;
  onSlow: (ms: number) => void;
}

/**
 * Runs a set of simulation jobs whenever their inputs change (auto mode) or
 * when Recalculate is pressed (manual mode). Keeps the last results meanwhile.
 */
function useSims<K extends string>(jobs: Record<K, Parameters<typeof runSim>> | null, ctl: SimCtl) {
  const key = jobs ? JSON.stringify(Object.keys(jobs).map((k) => [k, (jobs as any)[k][0].map((c: any) => [c.rid, c.fixed, c.solves.length, c.eligible]), (jobs as any)[k][1], (jobs as any)[k][3]])) : "";
  const [state, setState] = useState<{ key: string; results: Partial<Record<K, SimResult>>; running: boolean }>({ key: "", results: {}, running: false });
  const ranKey = useRef<string>("");
  const lastGen = useRef(ctl.gen);
  useEffect(() => {
    if (!jobs) return;
    const manualPress = ctl.gen !== lastGen.current;
    lastGen.current = ctl.gen;
    if (!ctl.auto && !manualPress && ranKey.current !== "") return; // manual mode: wait for the button
    if (key === ranKey.current && !manualPress) return;
    let cancelled = false;
    setState((s) => ({ ...s, running: true }));
    const entries = Object.entries(jobs) as [K, Parameters<typeof runSim>][];
    Promise.all(entries.map(([, args]) => runSim(...args))).then((rs) => {
      if (cancelled) return;
      ranKey.current = key;
      const results = {} as Partial<Record<K, SimResult>>;
      entries.forEach(([k], i) => (results[k] = rs[i]));
      setState({ key, results, running: false });
      const slowest = Math.max(...rs.map((r) => r.ms));
      if (slowest > SLOW_MS) ctl.onSlow(slowest);
    });
    return () => {
      cancelled = true;
    };
  }, [key, ctl.auto, ctl.gen]);
  return { results: state.results, running: state.running, stale: !!jobs && state.key !== key };
}

function SimBadge({ running, stale, auto }: { running: boolean; stale: boolean; auto: boolean }) {
  if (running) return <span class="simstate">Updating…</span>;
  if (stale && !auto) return <span class="simstate stale">Out of date · press Recalculate</span>;
  return null;
}

// ---- Root -------------------------------------------------------------------

export function Dashboard({ comp }: { comp?: string } = {}) {
  const COMP = comp ?? URL_COMP;
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notes, setNotes] = useState<Notes>({});
  const [live, setLive] = useState<LiveState | null>(null);
  const [liveId, setLiveId] = useState<string | null>(null);
  const store = useRef<LiveStore | null>(null);
  const [tab, setTab] = useState<Tab>("proj");
  // The Live feed tab only exists while the feed column is hidden; leave it if the window gets wide.
  useEffect(() => {
    const mq = matchMedia(`(min-width: ${FEED_COLUMN_MIN}px)`);
    const f = () => mq.matches && setTab((t) => (t === "feed" ? "odds" : t));
    f();
    mq.addEventListener("change", f);
    return () => mq.removeEventListener("change", f);
  }, []);
  const [event, setEvent] = useState<string>("333");
  const [auto, setAuto] = useAutoSim();
  const [gen, setGen] = useState(0);
  const [slowNote, setSlowNote] = useState<string | null>(null);
  const [field, setField] = useState<"auto" | "chalk" | "real">("auto");
  // Until someone picks an event, show the final that's running (or next).
  const picked = useRef(false);
  const focusEvent = snap ? (() => { const f = focusFinal(snap, live, Date.now()); return f.kind === "none" ? null : f.event; })() : null;
  useEffect(() => {
    if (!picked.current && focusEvent) setEvent(focusEvent);
  }, [focusEvent]);

  useEffect(() => {
    let retry: ReturnType<typeof setTimeout> | undefined;
    loadSnapshot(COMP)
      .then((s) => {
        setSnap(s);
        setEvent(s.config.events[0] ?? "333");
        loadNotes(COMP).then(setNotes);
        const connect = (liveId: string) => {
          setLiveId(liveId);
          const st = new LiveStore(liveId, { api: LIVE_API, pollSeconds: POLL });
          store.current = st;
          st.subscribe(setLive);
          st.start();
        };
        if (LIVE_ID || s.liveId) connect((LIVE_ID || s.liveId)!);
        else {
          // Not on WCA Live when the snapshot was built: look again every 10 minutes.
          const look = () =>
            findLiveId(s.competition, s.name, LIVE_API)
              .then((id) => (id ? connect(id) : (retry = setTimeout(look, 600_000))))
              .catch(() => (retry = setTimeout(look, 600_000)));
          look();
        }
      })
      .catch((e: Error) => setError(e.message));
    return () => {
      clearTimeout(retry);
      store.current?.stop();
    };
  }, []);

  const ctl: SimCtl = {
    auto,
    gen,
    onSlow: (ms) => {
      if (!auto) return;
      setAuto(false);
      setSlowNote(`Simulations took ${(ms / 1000).toFixed(1)} s on this device, so automatic updates are off. Press Recalculate to update.`);
    },
  };

  if (error) return <p class="error">Couldn't load the dashboard: {error}</p>;
  if (!snap) return <p class="muted">Loading…</p>;

  // [key, label, short label for narrow screens, only shown when the feed column is hidden]
  const tabs: [Tab, string, string?, boolean?][] = [
    ["proj", "Finals projections", "Projections"],
    ["odds", "Live odds"],
    ["prof", "Profiles"],
    ["hist", "Championship history", "History"],
    ["records", "Records"],
    ["live", "Live projections"],
    ["feed", "Live feed", undefined, true],
  ];

  return (
    <div class={`oc tab-${tab}`}>
      <div class="dash-head">
        <div>
          <h1>
            <a class="plink" href={`https://www.worldcubeassociation.org/competitions/${snap.competition}`} target="_blank" rel="noopener">
              {snap.name}
            </a>
          </h1>
          <p>
            Registered competitors only · {snap.people.length} competitors · list fixed{" "}
            {new Date(Math.min(Date.parse(snap.builtAt), Date.parse(snap.day0Iso + "T12:00:00Z"))).toLocaleDateString(undefined, { dateStyle: "medium" })}
          </p>
        </div>
        <div class="head-right">
          <Status snap={snap} live={live} />
          <Clocks tz={snap.timezone} />
        </div>
      </div>
      <div class="sim-bar">
        <label class="toggle">
          <input type="checkbox" checked={auto} onChange={(e) => setAuto((e.target as HTMLInputElement).checked)} />
          Update simulations automatically
        </label>
        <button type="button" class="btn" onClick={() => setGen((g) => g + 1)}>
          Recalculate
        </button>
        {slowNote && <span class="simstate stale">{slowNote}</span>}
      </div>
      <div class="layout">
        <section>
          <nav class="tabs" role="tablist">
            {tabs.map(([k, label, short, mOnly]) => (
              <button
                key={k}
                type="button"
                role="tab"
                aria-selected={tab === k}
                class={`tab${tab === k ? " on" : ""}${mOnly ? " m-only" : ""}`}
                data-short={short}
                onClick={() => setTab(k)}
              >
                {/* The short label is CSS-only (::after) so the tab's text stays the full label. */}
                <span class="tl">{label}</span>
              </button>
            ))}
          </nav>
          <div class="panel">
            {tab !== "feed" && (
              <div class="toolbar">
                <div class="chips">
                  {snap.config.events.map((e) => (
                    <button key={e} type="button" class={`chip${e === event ? " on" : ""}`} onClick={() => { picked.current = true; setEvent(e); }}>
                      {EVENT_NAMES[e] ?? e}
                    </button>
                  ))}
                </div>
              </div>
            )}
            <EventTabs
              key={event}
              snap={snap}
              event={event}
              live={live}
              tab={tab}
              ctl={ctl}
              notes={notes}
              field={field}
              setField={setField}
            />
          </div>
        </section>
        <aside class="feed">
          <Feed snap={snap} live={live} liveId={liveId} />
        </aside>
      </div>
      <p class="foot sim-foot">
        Simulations: {SIMS.toLocaleString()} per run
        {timings.length ? ` · last run ${timings[timings.length - 1]!.toFixed(0)} ms` : ""} · data as of{" "}
        {new Date(snap.builtAt).toLocaleString()} · results from WCA Live
      </p>
    </div>
  );
}

/** Digital clocks: the viewer's time and the competition's, or one when they match. */
function Clocks({ tz }: { tz: string }) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(t);
  }, []);
  const fmt = (zone?: string) => now.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit", second: "2-digit", timeZone: zone });
  const city = (z: string) => z.split("/").pop()!.replace(/_/g, " ");
  const same = fmt(tz) === fmt();
  return (
    <div class="clocks">
      {same ? (
        <span>
          <small>{city(tz)} · your time</small> <b>{fmt(tz)}</b>
        </span>
      ) : (
        <>
          <span>
            <small>Your time</small> <b>{fmt()}</b>
          </span>
          <span>
            <small>{city(tz)}</small> <b>{fmt(tz)}</b>
          </span>
        </>
      )}
    </div>
  );
}

function Status({ snap, live }: { snap: Snapshot; live: LiveState | null }) {
  if (live?.error)
    return (
      <span class="status err">
        <span class="dot" />
        WCA Live unreachable, retrying
      </span>
    );
  const f = focusFinal(snap, live, Date.now());
  if (f.kind === "live")
    return (
      <span class="status">
        <span class="dot" />
        Live · {EVENT_NAMES[f.event] ?? f.event} Final in progress
      </span>
    );
  if (f.kind === "none")
    return (
      <span class="status">
        <span class="dot idle" />
        No finals left
      </span>
    );
  const name = `${EVENT_NAMES[f.event] ?? f.event} Final`;
  return (
    <span class="status">
      <span class="dot idle" />
      Between finals · next: {name}
      {f.late ? `, due ${when(f.start)}` : ` ${when(f.start)}`}
    </span>
  );
}

/** A time, with the weekday when it isn't today. */
function when(iso: string) {
  const d = new Date(iso);
  if (new Date().toDateString() === d.toDateString()) return clock(d);
  return `${d.toLocaleDateString(undefined, { weekday: "short" })} ${clock(d)}`;
}

/**
 * The final to put in front of people: the one being entered right now (the
 * most recent entry if several), else the next final that hasn't started on
 * WCA Live. A final past its scheduled start stays "next" (late) until it
 * starts or finishes.
 */
export function focusFinal(
  snap: Snapshot,
  live: LiveState | null,
  now: number,
): { kind: "live"; event: string } | { kind: "next"; event: string; start: string; late: boolean } | { kind: "none" } {
  const running = [...(live?.rounds.values() ?? [])].filter(
    (r) => r.isFinal && r.open && !r.finished && !LOG_ONLY.has(r.event) && r.results.some((x) => x.attempts.some((v) => v !== 0)),
  );
  if (running.length) return { kind: "live", event: running.sort((a, b) => b.lastEntry - a.lastEntry)[0]!.event };
  const started = (ev: string) => {
    const sum = live?.summaries.find((x) => x.event === ev && x.number === x.of);
    if (!sum) return false;
    const round = live?.rounds.get(sum.id);
    return sum.finished || sum.numEntered > 0 || !!round?.results.some((x) => x.attempts.some((v) => v !== 0));
  };
  const finals = snap.schedule.filter((a) => {
    const m = /^([^-]+)-r(\d+)$/.exec(a.code);
    return m && snap.config.events.includes(m[1]!) && Number(m[2]) === (snap.rounds[m[1]!]?.length ?? 0);
  });
  const hasLive = !!live && live.summaries.length > 0;
  for (const a of finals) {
    const ev = /^([^-]+)/.exec(a.code)![1]!;
    const start = Date.parse(a.start);
    // Without WCA Live, go by the schedule (with an hour's grace for a late start).
    if (hasLive ? started(ev) : start < now - 3_600_000) continue;
    return { kind: "next", event: ev, start: a.start, late: start < now };
  }
  return { kind: "none" };
}

// ---- Per event ------------------------------------------------------------

function EventTabs({
  snap,
  event,
  live,
  tab,
  ctl,
  notes,
  field,
  setField,
}: {
  snap: Snapshot;
  event: string;
  live: LiveState | null;
  tab: Tab;
  ctl: SimCtl;
  notes: Notes;
  field: "auto" | "chalk" | "real";
  setField: (f: "auto" | "chalk" | "real") => void;
}) {
  const [file, setFile] = useState<EventFile | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    loadEvent(snap.competition, event).then(setFile, (e: Error) => setErr(e.message));
  }, [event]);
  const liveRounds = useMemo(() => [...(live?.rounds.values() ?? [])].filter((r) => r.event === event), [live, event]);
  const model = useMemo(() => (file ? buildEventModel(snap, file, liveRounds) : null), [file, liveRounds]);
  if (err) return <p class="error">Couldn't load {event}: {err}</p>;
  if (tab === "hist") return <HistoryTab snap={snap} event={event} />;
  if (!model) return <p class="muted">Loading…</p>;
  // Records: only the finalists' countries and continents (real finalists once known, else the chalk final).
  if (tab === "records") return <RecordsTab snap={snap} event={event} live={live} finalists={model.real ?? model.chalk} real={!!model.real} />;
  const useReal = field === "real" ? !!model.real : field === "auto" ? !!model.real : false;
  const finalists = useReal ? model.real! : model.chalk;
  switch (tab) {
    case "proj":
      return <ProjTab model={model} finalists={finalists} useReal={useReal} setField={setField} ctl={ctl} snap={snap} />;
    case "odds":
      return <OddsTab model={model} ctl={ctl} snap={snap} />;
    case "prof":
      return <ProfTab model={model} finalists={finalists} ctl={ctl} notes={notes} snap={snap} />;
    case "live":
      return <LiveTab model={model} />;
    default:
      return null;
  }
}

function FieldToggle({ model, useReal, setField }: { model: EventModel; useReal: boolean; setField: (f: "chalk" | "real") => void }) {
  if (!model.real) return <span class="lbl-note">Chalk final: top {model.finalSize} on the psych sheet</span>;
  return (
    <div class="seg" role="group" aria-label="Finalists">
      <button type="button" class={!useReal ? "on" : ""} onClick={() => setField("chalk")}>
        Chalk (psych sheet)
      </button>
      <button type="button" class={useReal ? "on" : ""} onClick={() => setField("real")}>
        Real finalists
      </button>
    </div>
  );
}

const eventLabel = (e: string) => EVENT_NAMES[e] ?? e;
const resultWord = (m: EventModel) => (m.format.sortBy === "single" ? "single" : m.format.kind === "mo3" ? "mean" : "average");

// ---- Finals projections ---------------------------------------------------

function ProjTab({
  model,
  finalists,
  useReal,
  setField,
  ctl,
  snap,
}: {
  model: EventModel;
  finalists: Finalist[];
  useReal: boolean;
  setField: (f: "chalk" | "real") => void;
  ctl: SimCtl;
  snap: Snapshot;
}) {
  const inputs = modelInputs(finalists, 0);
  const { results, running, stale } = useSims({ proj: [inputs, model.format, SIMS, seedOf(`${model.event}:proj:${useReal}`)] }, ctl);
  const r = results.proj;
  const idx = new Map(r?.rids.map((rid, i) => [rid, i]));
  const vals = finalists.flatMap((f) => {
    const i = idx.get(f.rid);
    return i === undefined || !r ? [] : [r.q10[i]!, r.q90[i]!].filter((v) => v < DNF_V && !Number.isNaN(v));
  });
  const lo = Math.min(...vals), hi = Math.max(...vals);
  const X = (v: number) => (hi > lo ? ((v - lo) / (hi - lo)) * 100 : 50);
  const word = resultWord(model);
  // Best-of events: simulated singles are drawn from past solves, so they can never beat the PR single.
  const showPr = model.format.sortBy === "average";
  return (
    <>
      <div class="sec-title">
        <h2>
          {eventLabel(model.event)} Final · projected <SimBadge running={running} stale={stale} auto={ctl.auto} />
        </h2>
        <FieldToggle model={model} useReal={useReal} setField={setField} />
      </div>
      <div class="tbl">
        <table>
          <thead>
            <tr>
              <th>#</th>
              <th>Competitor</th>
              <th class="r">Win %</th>
              <th class="r wrap">Incoming seed</th>
              <th class="r wrap">Expected {word} range</th>
              {showPr && <th class="r wrap">PR chance</th>}
              <th class="r">PR</th>
            </tr>
          </thead>
          <tbody>
            {finalists.map((f, n) => {
              const i = idx.get(f.rid);
              const intl = !f.eligible;
              if (intl || f.nSolves === 0)
                return (
                  <tr key={f.rid} class="dim">
                    <td class="num">{n + 1}</td>
                    <td>
                      <Name name={f.name} iso2={f.country} intl={intl} id={f.wcaId} />
                    </td>
                    <td class="r muted">{intl ? "not simulated" : "no solves"}</td>
                    <td class="num r">#{f.seed}</td>
                    <td class="r muted">—</td>
                    {showPr && <td class="r muted">—</td>}
                    <td class="num r">{fmtR(f.pr)}</td>
                  </tr>
                );
              const w = r && i !== undefined ? r.win[i]! : undefined;
              const q10 = r && i !== undefined ? r.q10[i]! : NaN;
              const q50 = r && i !== undefined ? r.q50[i]! : NaN;
              const q90 = r && i !== undefined ? r.q90[i]! : NaN;
              return (
                <tr key={f.rid}>
                  <td class="num">{n + 1}</td>
                  <td>
                    <Name name={f.name} iso2={f.country} id={f.wcaId} />
                    {f.few && (
                      <span class="few" title={`Only ${f.nSolves} solves in the model`}>
                        few solves
                      </span>
                    )}
                  </td>
                  <td class="r num">
                    <span class="wbar">
                      <i style={{ width: `max(2px, calc(var(--wbar) * ${(w ?? 0).toFixed(4)}))` }} />
                      <span>
                        <b>{pct(w)}</b>
                      </span>
                    </span>
                  </td>
                  <td class="num r">#{f.seed}</td>
                  <td class="r">
                    <span class="rngcell">
                      {q10 < DNF_V && q90 < DNF_V && (
                        <span class="rng">
                          <i style={{ left: `${X(q10)}%`, width: `${X(q90) - X(q10)}%` }} />
                          <b style={{ left: `${X(q50)}%` }} />
                        </span>
                      )}
                      <span class="rngtxt num">{Number.isNaN(q10) ? "—" : `${fmtR(q10)}–${fmtR(q90)}`}</span>
                    </span>
                  </td>
                  {showPr && <td class="num r">{r && i !== undefined ? pct(r.prChance[i]) : "—"}</td>}
                  <td class="num r">{fmtR(f.pr)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p class="foot">
        Range is the middle 80% of simulated {word}s (tick = median).{" "}
        {showPr ? (
          <>
            <b>PR chance</b> is the chance of beating their PR {word} in the final.{" "}
          </>
        ) : (
          "No PR chance for best-of events: the model draws from past solves, so it never beats a PR single. "
        )}
        Finalists who can't become {snap.config.title} champion
        are marked Intl and left out of the simulation. "Few solves" means fewer than 20 solves in the model.
      </p>
    </>
  );
}

// ---- Live odds --------------------------------------------------------------

function OddsTab({ model, ctl, snap }: { model: EventModel; ctl: SimCtl; snap: Snapshot }) {
  const field = model.real ?? model.chalk;
  const fmt = model.format;
  const n = fmt.n;
  const [whatIf, setWhatIf] = useState<Map<number, (number | null)[]>>(new Map());
  const [sel, setSel] = useState<number | null>(null);
  /** Replay position after the final (attempts in), null = the end. */
  const [scrub, setScrub] = useState<number | null>(null);
  const eligible = field.filter((f) => f.eligible && f.nSolves > 0);
  const selected = sel ?? eligible[0]?.rid ?? null;

  // Drop what-if values once the real attempt is in.
  const cleaned = useMemo(() => {
    const m = new Map<number, (number | null)[]>();
    for (const [rid, vals] of whatIf) {
      const f = field.find((x) => x.rid === rid);
      const entered = f ? f.attempts.filter((v) => v !== 0).length : 0;
      const keep = vals.map((v, i) => (i < entered ? null : v));
      if (keep.some((v) => v !== null)) m.set(rid, keep);
    }
    return m;
  }, [whatIf, field]);
  useEffect(() => {
    if (cleaned.size !== whatIf.size || [...cleaned].some(([k, v]) => whatIf.get(k)?.join() !== v.join())) setWhatIf(cleaned);
  }, [cleaned]);

  const entered = field.map((f) => f.attempts.filter((v) => v !== 0).length);
  const byRid = new Map(field.map((f) => [f.rid, f]));
  // x = attempts entered so far by finalists who can win, in the order they
  // came in; one point after each.
  const rows: OrderRow[] = model.real
    ? eligible.map((f) => ({ rid: f.rid, attempts: f.attempts, enteredAt: f.live?.enteredAt ? Date.parse(f.live.enteredAt) : null, seed: f.seed }))
    : [];
  // The page's own estimate (what it saw while open, else rebuilt from WCA
  // Live's save times), used where the recorded order has nothing.
  const guess = useAttemptOrder(`oc-order:${snap.competition}:${model.event}`, rows, attemptGap(eligible.map((f) => f.prs)));
  const feed = useOrderFeed(snap.competition, model.finalRound?.finished ? model.finalRound.id : null);
  const log = (model.finalRound && feed?.rounds[model.finalRound.id]) || null;
  const recorded = !!log && log.events.length > 0;
  const steps: Step[] = model.real ? timeline(new Map(rows.map((r) => [r.rid, r.attempts])), log, guess) : [];
  const N = steps.length;
  const seed = seedOf(`${model.event}:odds`);
  // Each finalist's attempts as they stood after each step (later corrections not yet applied).
  const vals = valuesAt(eligible.map((f) => f.rid), steps);
  const stepText = (st: Step) => {
    const who = shortName(byRid.get(st.rid)!.name);
    return st.from === undefined ? `${who} · attempt ${st.k}: ${fmtTime(st.v)}` : `${who} · attempt ${st.k} corrected: ${fmtTime(st.from)} → ${fmtTime(st.v)}`;
  };
  const xMax = Math.max(N, rows.length ? rows.reduce((t, r) => t + (isDone(r.attempts, fmt) ? r.attempts.filter((v) => v !== 0).length : n), 0) : eligible.length * n, 1);
  // Corrections don't count towards "everyone has done attempt k".
  const marks = roundMarks(rows, steps.map((st): AttemptRef => (st.from === undefined ? [st.rid, st.k] : [-1, 0])), fmt);
  // x axis in % through the final: attempts entered over all the attempts the
  // final will have. (Per-attempt marks bunched up when groups were entered late.)
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((p) => ({ x: p * xMax, label: `${p * 100}%`, reached: true }));
  const wiActive = cleaned.size > 0;
  let wiN = 0;
  for (const vals of cleaned.values()) vals.forEach((v) => v !== null && wiN++);
  const nowJobs: Record<string, Parameters<typeof runSim>> = { now: [modelInputs(field), fmt, SIMS, seed] };
  if (wiActive) nowJobs.wi = [modelInputs(field, undefined, cleaned), fmt, SIMS, seed];
  const histJobs: Record<string, Parameters<typeof runSim>> = {};
  for (let i = 0; i < N; i++) histJobs[`h${i}`] = [modelInputs(field, vals[i]), fmt, HIST_SIMS, seed];
  // The bars' job first: the worker runs jobs in order.
  const nowSims = useSims(nowJobs, ctl);
  const hist = useSims(N ? histJobs : null, ctl);
  const results = nowSims.results;
  const running = nowSims.running || hist.running;
  const stale = nowSims.stale || (N > 0 && hist.stale);

  const toMap = (r?: SimResult) => new Map(r ? r.rids.map((rid, i) => [rid, Number.isNaN(r.win[i]!) ? 0 : r.win[i]!]) : []);
  const points: LinePoint[] = [];
  for (let i = 0; i < N; i++) {
    const r = hist.results[`h${i}`];
    if (r) points.push({ x: i, win: toMap(r), moving: false });
  }
  if (results.now) points.push({ x: N, win: toMap(results.now), moving: false });
  const cur = results.now;
  const wi = results.wi;
  const now = toMap(cur);
  const after = toMap(wi);
  const ranked = eligible.map((f) => f.rid).sort((a, b) => (now.get(b) ?? 0) - (now.get(a) ?? 0));
  // Colours stay with a finalist for the whole final (the 5 with the best win chance at any point), so a change of leader doesn't repaint the lines.
  const slots = colorSlots(points.length ? points.map((p) => p.win) : [now], SERIES.length);
  const colorOf = new Map([...slots].map(([rid, i]) => [rid, SERIES[i]!]));
  const legend = [...slots].sort((a, b) => a[1] - b[1]).map(([rid]) => rid);
  const names = new Map(eligible.map((f) => [f.rid, f.name]));
  const dots = steps.flatMap((st, i) => (colorOf.has(st.rid) ? [{ rid: st.rid, x: i + 1, title: stepText(st), keep: st.from !== undefined }] : []));
  // Replay slider once the final is over: the line, dots and bars as of attempt `at`.
  const finished = !!model.finalRound?.finished && N > 0;
  const at = finished && scrub !== null ? Math.min(scrub, N) : N;
  const scrubbing = at < N;
  const shown = scrubbing ? points.filter((p) => p.x <= at) : points;
  const atWin = scrubbing ? toMap(hist.results[`h${at}`]) : now;
  const stops = [...new Set([0, ...marks.map((m) => m.x), N])].sort((a, b) => a - b);
  const atLabel = (() => {
    if (at === 0) return "Before the final";
    if (at === N) return `End of the final${steps[N - 1]?.from !== undefined ? ` · last change: ${stepText(steps[N - 1]!)}` : ` · all ${N} attempts`}`;
    const mark = marks.find((m) => m.x === at);
    return `After ${at} of ${N} · ${stepText(steps[at - 1]!)}${mark ? ` · everyone has done attempt ${mark.k}` : ""}`;
  })();
  const bars = (scrubbing ? [...ranked].sort((x, y) => (atWin.get(y) ?? 0) - (atWin.get(x) ?? 0)) : ranked)
    .filter((rid) => (atWin.get(rid) ?? 0) > 0.01 || (wiActive && (after.get(rid) ?? 0) > 0.01))
    .map((rid) => ({ rid, now: atWin.get(rid) ?? 0, after: wiActive ? after.get(rid) ?? 0 : undefined }));
  const attemptsDone = scrubbing ? new Map([...vals[at]!].map(([rid, v]) => [rid, v.filter((x) => x !== undefined && x !== 0).length])) : new Map(field.map((f, i) => [f.rid, entered[i]!]));
  const roundState = model.finalRound
    ? `Final · ${field.filter((f) => isDone(f.attempts, fmt)).length} of ${field.length} done`
    : model.real
      ? "Final not started · finalists set"
      : "Final not started · chalk finalists";

  return (
    <>
      <div class="sec-title">
        <h2>
          {eventLabel(model.event)} Final · live odds <SimBadge running={running} stale={stale} auto={ctl.auto} />
        </h2>
        <span>{roundState}</span>
      </div>
      <div class="card">
          <h3>Win chance through the final</h3>
          <p class="hint">
            One line per finalist who can win · x = how far through the final, by attempts entered · dot = that finalist's own attempt{wiActive ? " · dashed = what if" : ""}
            {N > 0 && !recorded ? " · attempt order estimated" : ""}
          </p>
          <LineChart points={shown} xMax={xMax} ticks={ticks} dots={scrubbing ? dots.filter((d) => d.x <= at) : dots} names={names} colorOf={colorOf} whatIf={wiActive && wi ? { x: Math.min(xMax, N + wiN), win: after, moving: true } : null} />
          <div class="legend-row">
            {legend.map((rid) => (
              <span key={rid}>
                <i style={{ background: colorOf.get(rid) }} />
                {shortName(names.get(rid) ?? "")}
              </span>
            ))}
            {eligible.length > legend.length && (
              <span>
                <i style={{ background: "var(--text-3)", opacity: 0.5 }} />
                Everyone else
              </span>
            )}
          </div>
          {finished && (
            <div class="scrub">
              <button type="button" class="btn" aria-label="Back to the previous attempt mark" disabled={at === 0} onClick={() => setScrub([...stops].reverse().find((x) => x < at) ?? 0)}>
                ◀
              </button>
              <input
                type="range"
                min={0}
                max={N}
                step={1}
                value={at}
                list={`marks-${model.event}`}
                aria-label="Replay the final attempt by attempt"
                onInput={(e) => setScrub(Number((e.target as HTMLInputElement).value))}
              />
              <datalist id={`marks-${model.event}`}>
                {stops.map((x) => (
                  <option key={x} value={x} />
                ))}
              </datalist>
              <button type="button" class="btn" aria-label="Forward to the next attempt mark" disabled={at === N} onClick={() => setScrub(stops.find((x) => x > at) ?? N)}>
                ▶
              </button>
              <span class="scrub-lbl">{atLabel}</span>
            </div>
          )}
      </div>
      <div class="odds-lower">
        <div class="card">
          <h3>{scrubbing ? "Win chance at this point" : "Win chance now"}</h3>
          <p class="hint">Finalists above 1%{wiActive ? " · solid = now, dashed = what if" : ""}</p>
          <BarChart rows={bars} colorOf={colorOf} names={names} attemptsDone={attemptsDone} n={n} />
        </div>
      <WhatIf
        field={field}
        eligible={eligible}
        fmt={fmt}
        selected={selected}
        setSel={setSel}
        whatIf={cleaned}
        setWhatIf={setWhatIf}
        now={now}
        after={after}
        cur={cur}
        wi={wi}
        names={names}
      />
      </div>
      <p class="foot">
        Same model as Finals projections, rerun with the entered attempts fixed. Finalists who can't become {snap.config.title} champion are left out.
      </p>
    </>
  );
}

/** The final's attempt order as this page has seen it, kept across reloads. */
function useAttemptOrder(key: string, rows: OrderRow[], gapMs: number): AttemptRef[] {
  let prev: AttemptRef[] = [];
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? "[]");
    if (Array.isArray(v)) prev = v.filter((x) => Array.isArray(x) && x.length === 2 && x.every(Number.isInteger));
  } catch {}
  const order = attemptOrder(rows, prev, gapMs);
  const text = JSON.stringify(order);
  useEffect(() => {
    try {
      if (rows.length && localStorage.getItem(key) !== text) localStorage.setItem(key, text);
    } catch {}
  }, [key, text]);
  return order;
}

function WhatIf({
  field,
  eligible,
  fmt,
  selected,
  setSel,
  whatIf,
  setWhatIf,
  now,
  after,
  cur,
  wi,
  names,
}: {
  field: Finalist[];
  eligible: Finalist[];
  fmt: EventModel["format"];
  selected: number | null;
  setSel: (rid: number) => void;
  whatIf: Map<number, (number | null)[]>;
  setWhatIf: (m: Map<number, (number | null)[]>) => void;
  now: Map<number, number>;
  after: Map<number, number>;
  cur?: SimResult;
  wi?: SimResult;
  names: Map<number, string>;
}) {
  const f = field.find((x) => x.rid === selected);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [bad, setBad] = useState<Set<number>>(new Set());
  if (!f) return null;
  const entered = f.attempts.filter((v) => v !== 0);
  const mine = whatIf.get(f.rid) ?? [];
  // Entered attempts, then what-if ones, for the averages.
  const extra = mine.filter((v, i) => i >= entered.length && v !== null && v !== undefined) as number[];
  const known = [...entered, ...extra];
  const hyp = extra.length > 0;
  const range = fmt.kind === "ao5" && fmt.sortBy === "average" ? possibleRange(known, fmt) : undefined;
  const commit = (i: number, text: string) => {
    const next = new Map(whatIf);
    const vals = [...(next.get(f.rid) ?? Array(fmt.n).fill(null))];
    while (vals.length < fmt.n) vals.push(null);
    const b = new Set(bad);
    if (text.trim() === "") {
      vals[i] = null;
      b.delete(i);
    } else {
      const v = parseTime(text);
      if (v === null) {
        b.add(i);
        setBad(b);
        return;
      }
      b.delete(i);
      vals[i] = v;
    }
    setBad(b);
    if (vals.some((v) => v !== null)) next.set(f.rid, vals);
    else next.delete(f.rid);
    setWhatIf(next);
    setDrafts((d) => {
      const c = { ...d };
      delete c[`${f.rid}:${i}`];
      return c;
    });
  };
  const idx = (r: SimResult | undefined, rid: number) => r?.rids.indexOf(rid) ?? -1;
  const prBefore = cur && idx(cur, f.rid) >= 0 ? cur.prChance[idx(cur, f.rid)] : undefined;
  const prAfter = wi && idx(wi, f.rid) >= 0 ? wi.prChance[idx(wi, f.rid)] : undefined;
  const active = whatIf.size > 0;
  const changes = [...names.keys()]
    .filter((rid) => (now.get(rid) ?? 0) > 0.01 || (after.get(rid) ?? 0) > 0.01)
    .sort((a, b) => (after.get(b) ?? 0) - (after.get(a) ?? 0));
  const d = (a: number, b: number) => {
    const v = Math.round((b - a) * 100);
    return <span class={`delta ${v > 0 ? "up" : v < 0 ? "down" : ""}`}>{v > 0 ? "+" : ""}{v}</span>;
  };
  return (
    <div class={`whatif${active ? " active" : ""}`}>
      <h3>
        What if {active && <span class="wi-on">What-if active · {[...whatIf.values()].flat().filter((v) => v !== null).length} hypothetical attempts</span>}
        <span>Changes nothing on the site, only this view</span>
      </h3>
      <div class="wi-grid">
        <label class="wi-who">
          <span class="lbl">Competitor</span>
          <select class="select" value={f.rid} onChange={(e) => setSel(Number((e.target as HTMLSelectElement).value))}>
            {eligible.map((x) => (
              <option key={x.rid} value={x.rid}>
                {plainName(x.name)}
                {whatIf.has(x.rid) ? " ●" : ""}
              </option>
            ))}
          </select>
        </label>
        <div class="wi-body">
        <div class="wi-attempts">
          {Array.from({ length: fmt.n }, (_, i) => {
            const locked = i < entered.length;
            const key = `${f.rid}:${i}`;
            const val = locked ? fmtTime(entered[i]) : drafts[key] ?? (mine[i] ? fmtTime(mine[i]) : "");
            return (
              <label key={key} class="wi-att">
                <span class="lbl">{i + 1}</span>
                <input
                  class={`input${locked ? " locked" : ""}${bad.has(i) ? " bad" : ""}${!locked && mine[i] ? " hyp" : ""}`}
                  value={val}
                  disabled={locked}
                  inputMode="decimal"
                  placeholder={locked ? "" : "—"}
                  aria-label={`Attempt ${i + 1}${locked ? " (entered on WCA Live)" : ""}`}
                  onInput={(e) => setDrafts((dd) => ({ ...dd, [key]: (e.target as HTMLInputElement).value }))}
                  onBlur={(e) => commit(i, (e.target as HTMLInputElement).value)}
                  onKeyDown={(e) => e.key === "Enter" && commit(i, (e.target as HTMLInputElement).value)}
                />
              </label>
            );
          })}
        </div>
        <div class="wi-avgs">
          <div>
            <span>{fmt.sortBy === "single" ? "Best so far" : "Projected"}</span>
            <b>{fmtR(projected(known, fmt))}</b>
          </div>
          {range !== undefined && (
            <>
              <div>
                <span title="Best possible average">BPA</span>
                <b>{range ? fmtR(range.bpa) : "N/A"}</b>
              </div>
              <div>
                <span title="Worst possible average">WPA</span>
                <b>{range ? fmtR(range.wpa) : "N/A"}</b>
              </div>
            </>
          )}
          <small class="muted">{hyp ? "with your what-if times" : "from WCA Live"}</small>
        </div>
        </div>
        <div class="btnrow">
          <button type="button" class="btn" disabled={!active} onClick={() => setWhatIf(new Map())}>
            Clear what-if
          </button>
        </div>
      </div>
      <p class="hint">Type like WCA Live: 571 = 5.71, 10234 = 1:02.34, d or / = DNF. Grey boxes are attempts already entered on WCA Live.</p>
      {active && (
        <div class={`wi-out${fmt.sortBy === "average" ? "" : " solo"}`}>
          <div class="tbl">
            <table>
              <thead>
                <tr>
                  <th>Finalist</th>
                  <th class="r">Now</th>
                  <th class="r">What if</th>
                  <th class="r">Change</th>
                </tr>
              </thead>
              <tbody>
                {changes.map((rid) => (
                  <tr key={rid} class={rid === f.rid ? "now" : ""}>
                    <td>{plainName(names.get(rid) ?? "")}</td>
                    <td class="r num">{pct(now.get(rid))}</td>
                    <td class="r num">
                      <b>{pct(after.get(rid))}</b>
                    </td>
                    <td class="r num">{d(now.get(rid) ?? 0, after.get(rid) ?? 0)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {fmt.sortBy === "average" && (
          <div class="stat">
            <div class="k">
              {shortName(f.name)} chance to PR ({fmtR(f.pr)})
            </div>
            <div class="v">
              {pct(prAfter)} <small>from {pct(prBefore)}</small>
            </div>
          </div>
          )}
        </div>
      )}
    </div>
  );
}

// ---- Profiles ---------------------------------------------------------------

const TIER: Record<string, string> ={ world: "World", continent: "Continental", national: "National" };

/** Facts a commentator has ticked off as mentioned, kept in this browser only. */
function useMentioned(comp: string) {
  const key = `oc-mentioned:${comp}`;
  const read = () => {
    try {
      return new Set<string>(JSON.parse(localStorage.getItem(key) ?? "[]"));
    } catch {
      return new Set<string>();
    }
  };
  const [done, setDone] = useState(read);
  useEffect(() => {
    setDone(read());
    // Another tab ticked something.
    const onStorage = (e: StorageEvent) => e.key === key && setDone(read());
    addEventListener("storage", onStorage);
    return () => removeEventListener("storage", onStorage);
  }, [key]);
  const toggle = (id: string, on: boolean) => {
    const next = new Set(read());
    if (on) next.add(id);
    else next.delete(id);
    setDone(next);
    try {
      localStorage.setItem(key, JSON.stringify([...next]));
    } catch {
      // Storage off: ticks last until the page closes.
    }
  };
  return [done, toggle] as const;
}

function ProfTab({ model, finalists, ctl, notes, snap }: { model: EventModel; finalists: Finalist[]; ctl: SimCtl; notes: Notes; snap: Snapshot }) {
  const [picks, setPicks] = useState<(number | null)[]>([null, null, null]);
  const [mentioned, setMentioned] = useMentioned(snap.competition);
  const { results } = useSims({ proj: [modelInputs(finalists, 0), model.format, SIMS, seedOf(`${model.event}:proj:${!!model.real}`)] }, ctl);
  const r = results.proj;
  const bySeed = [...finalists].sort((a, b) => a.seed - b.seed);
  return (
    <>
      <div class="cards3">
        {[0, 1, 2].map((slot) => {
          const f = finalists.find((x) => x.rid === picks[slot]) ?? bySeed[slot];
          if (!f) return null;
          const i = r?.rids.indexOf(f.rid) ?? -1;
          const note = (f.wcaId ? notes[f.wcaId] : undefined) ?? notes[plainName(f.name)];
          const points = pickFacts(note, model.event);
          return (
            <div class="pcard" key={slot}>
              <div class="photo">
                {f.photo ? <img src={f.photo} alt="" loading="lazy" /> : <span class="initials">{initials(f.name)}</span>}
                <div class="badge">
                  {f.stars && <span class="stars" title={`${f.stars.n}× ${TIER[f.stars.tier]} champion`}>{"★".repeat(Math.min(f.stars.n, 10))}</span>}
                  <Flag iso2={f.country} name={f.country} />
                </div>
                <select
                  class="select pick"
                  value={f.rid}
                  aria-label="Change finalist"
                  onChange={(e) => {
                    const p = [...picks];
                    p[slot] = Number((e.target as HTMLSelectElement).value);
                    setPicks(p);
                  }}
                >
                  {bySeed.map((x) => (
                    <option key={x.rid} value={x.rid}>
                      #{x.seed} {plainName(x.name)}
                    </option>
                  ))}
                </select>
                <span class="seedtag">Seed #{f.seed}</span>
              </div>
              <div class="pbody">
                <h3>
                  <PLink id={f.wcaId}>{plainName(f.name)}</PLink>
                </h3>
                <div class="tier">
                  {f.stars ? `${f.stars.n}× ${TIER[f.stars.tier]} ${eventLabel(model.event)} champion` : `No ${eventLabel(model.event)} titles yet`}
                  {!f.eligible && " · can't win here"}
                </div>
                <div class="kv">
                  <div>
                    <div class="k">PR average</div>
                    <div class="v">{fmtR(f.pra)}</div>
                  </div>
                  <div>
                    <div class="k">PR single</div>
                    <div class="v">{fmtR(f.prs)}</div>
                  </div>
                  {f.earlier.map((e) => (
                    <div key={e.round}>
                      <div class="k">{roundName(e.round, e.of)}</div>
                      <div class="v">
                        {fmtR(model.format.sortBy === "average" && e.average ? e.average : e.best)}{" "}
                        {e.ranking && <small>({ordinal(e.ranking)})</small>}
                      </div>
                    </div>
                  ))}
                  <div>
                    <div class="k">Win % (projection)</div>
                    <div class="v">{!f.eligible ? <small>not simulated</small> : i >= 0 && r ? pct(r.win[i]) : "—"}</div>
                  </div>
                </div>
                {points.length > 0 && (
                  <ul class="points">
                    {points.map((t) => {
                      const id = `${f.wcaId ?? plainName(f.name)}|${t}`;
                      const on = mentioned.has(id);
                      return (
                        <li key={t} class={on ? "said" : ""}>
                          <label>
                            <input type="checkbox" checked={on} onChange={(e) => setMentioned(id, (e.target as HTMLInputElement).checked)} />
                            <span>{t}</span>
                          </label>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            </div>
          );
        })}
      </div>
      <p class="foot">
        Stars sit above the flag like on a World Cup jersey: one per {eventLabel(model.event)} title at the highest level they've won (Worlds, then their
        continental championship, then their nationals). Cards start with the top 3 seeds of the {model.real ? "real finalists" : "chalk final"}. Notes come from
        the commentators' sheet; tick one once it's been said (remembered in this browser). Data as of {new Date(snap.builtAt).toLocaleDateString()}.
      </p>
    </>
  );
}

// ---- History ----------------------------------------------------------------

const kindWordOf = (event: string) => (event === "333bf" ? "single" : event === "666" || event === "777" ? "mean" : "average");

function Mini({
  title,
  name,
  initialsOf,
  country,
  photo,
  line,
}: {
  title: string;
  name: ComponentChildren;
  initialsOf: string;
  country: string;
  photo: string | null | undefined;
  line: string;
}) {
  return (
    <div class="mini">
      <div class="photo">
        {photo ? <img src={photo} alt="" loading="lazy" /> : <span class="initials">{initials(initialsOf)}</span>}
        <div class="badge">
          <Flag iso2={country} name={country} />
        </div>
      </div>
      <div class="mb">
        <div class="mk">{title}</div>
        <div class="mn">{name}</div>
        <div class="mr num">{line}</div>
      </div>
    </div>
  );
}

function HistoryTab({ snap, event }: { snap: Snapshot; event: string }) {
  const h = snap.history[event];
  const [tblRef, tblW] = useWidth(800);
  if (!h) return <p class="muted">No history for this event.</p>;
  const years = [...new Set(h.columns.flatMap((c) => c.champions.map((x) => x.year)))].sort((a, b) => b - a);
  // Compact table (short names, result under the name) when a name + result column per championship won't fit.
  const narrow = tblW < 70 + h.columns.length * 330;
  const kindWord = kindWordOf(event);
  return (
    <div class={`hist cols-${h.columns.length}`}>
      <div class="side">
        {h.columns.map((c) => {
          const w = c.champions[0];
          return w ? (
            <Mini
              key={c.type}
              title={`Defending ${c.label} champion`}
              name={<PLink id={w.id}>{plainName(w.name)}</PLink>}
              initialsOf={w.name}
              country={w.country}
              photo={c.photo}
              line={`${w.year} · ${fmtTime(w.result)} ${w.kind === "single" ? "single" : kindWord}`}
            />
          ) : null;
        })}
      </div>
      <div ref={tblRef}>
        <div class="sec-title">
          <h2>{eventLabel(event)} champions</h2>
          <span>Most recent first</span>
        </div>
        <div class="tbl">
          <table>
            <thead>
              <tr>
                <th>Year</th>
                {h.columns.map((c) =>
                  narrow ? (
                    <th key={c.type}>{c.label}</th>
                  ) : (
                    <>
                      <th key={c.type}>{c.label} champion</th>
                      <th class="r">Result</th>
                    </>
                  ),
                )}
              </tr>
            </thead>
            <tbody>
              {years.map((y) => (
                <tr key={y}>
                  <td class="num">{y}</td>
                  {h.columns.map((c, ci) => {
                    const w = c.champions.find((x) => x.year === y);
                    const defending = w && w === c.champions[0];
                    if (narrow)
                      return w ? (
                        <td key={c.type}>
                          <PLink id={w.id}>
                            <span class="sc">{shortName(w.name)}</span>
                          </PLink>
                          <div class="mres">{fmtTime(w.result)}</div>
                        </td>
                      ) : (
                        <td key={c.type} class="muted">
                          —
                        </td>
                      );
                    return w ? (
                      <>
                        <td key={c.type}>
                          <Name name={w.name} iso2={w.country} id={w.id} />
                          {defending && <span class="deftag">Defending</span>}
                        </td>
                        <td class="res r">{fmtTime(w.result)}</td>
                      </>
                    ) : (
                      <>
                        <td key={c.type} class="muted">
                          {ci === 0 ? `No ${c.label} Championship` : "—"}
                        </td>
                        <td />
                      </>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p class="foot">Result is the champion's {kindWord} in the final. Years with no championship of any kind are left out.</p>
      </div>
    </div>
  );
}

// ---- Records ----------------------------------------------------------------

function RecordsTab({ snap, event, live, finalists, real }: { snap: Snapshot; event: string; live: LiveState | null; finalists: Finalist[]; real: boolean }) {
  const shown = new Set<string>([snap.recordRegion]);
  for (const f of finalists) {
    shown.add(f.country);
    const c = snap.countryContinents?.[f.country];
    if (c) shown.add(c);
  }
  const base = (snap.records?.[event] ?? []).filter((r) => shown.has(r.key));
  const kindWord = kindWordOf(event) === "single" ? "average" : kindWordOf(event);
  // Records set here (WCA Live's NR/CR/WR tags) replace the old ones straight away.
  const rows = base.map((r) => ({ ...r, single: r.single && { ...r.single }, average: r.average && { ...r.average } }));
  const setHere = new Set<string>();
  const continentOf = new Map(Object.entries(snap.countryContinents ?? {}));
  if (live) {
    for (const round of live.rounds.values()) {
      if (round.event !== event) continue;
      for (const x of round.results) {
        for (const kind of ["single", "average"] as const) {
          const tag = kind === "single" ? x.singleTag : x.averageTag;
          const v = kind === "single" ? x.best : x.average;
          if (!tag || !["NR", "CR", "WR"].includes(tag) || v <= 0) continue;
          const hit = [x.iso2, ...(tag === "NR" ? [] : [continentOf.get(x.iso2)])];
          for (const r of rows) {
            if (!hit.includes(r.key)) continue;
            const holder = { id: x.wcaId ?? "", name: x.name, country: x.iso2, photo: snap.people.find((p) => p.rid === x.rid)?.photo ?? null };
            const cell = r[kind];
            if (!cell || v < cell.value) r[kind] = { value: v, holders: [holder] };
            else if (v === cell.value && !cell.holders.some((h) => h.id === holder.id)) cell.holders.push(holder);
            else continue;
            setHere.add(`${r.key}|${kind}`);
          }
        }
      }
    }
  }
  const featured = rows.find((r) => r.key === snap.recordRegion);
  const ordered = [
    ...(featured ? [featured] : []),
    ...rows.filter((r) => r !== featured && r.type === "continent").sort((a, b) => a.name.localeCompare(b.name)),
    ...rows.filter((r) => r !== featured && r.type === "country").sort((a, b) => a.name.localeCompare(b.name)),
  ];
  const names = (c: { holders: { id: string; name: string }[] }) =>
    c.holders.map((h, i) => (
      <Fragment key={h.id || h.name}>
        {i > 0 && ", "}
        <PLink id={h.id}>{plainName(h.name)}</PLink>
      </Fragment>
    ));
  const card = (kind: "single" | "average") => {
    const c = featured?.[kind];
    if (!featured || !c) return null;
    const h = c.holders[0]!;
    return (
      <Mini
        key={kind}
        title={`${featured.name} record · ${kind === "single" ? "single" : kindWord}`}
        name={names(c)}
        initialsOf={h.name}
        country={h.country}
        photo={h.photo}
        line={`${fmtTime(c.value)}${setHere.has(`${featured.key}|${kind}`) ? " · set here" : ""}`}
      />
    );
  };
  const cell = (r: (typeof rows)[number], kind: "single" | "average") => {
    const c = r[kind];
    if (!c) return <td class="muted">—</td>;
    return (
      <td>
        <b class="num">{fmtTime(c.value)}</b>
        {setHere.has(`${r.key}|${kind}`) && <span class="deftag">New</span>}
        {c.holders.map((h) => (
          <div key={h.id} class="holder">
            {r.type === "continent" && <Flag iso2={h.country} name={h.country} />}
            <PLink id={h.id}>{plainName(h.name)}</PLink>
          </div>
        ))}
      </td>
    );
  };
  if (!rows.length) return <p class="muted empty">No records for this event.</p>;
  return (
    <div class="hist">
      <div class="side">
        {card("single")}
        {card("average")}
      </div>
      <div>
        <div class="sec-title">
          <h2>{eventLabel(event)} records</h2>
          <span>Countries and continents of the {real ? "finalists" : "chalk finalists"}</span>
        </div>
        <div class="tbl">
          <table>
            <thead>
              <tr>
                <th>Region</th>
                <th>Single</th>
                <th>{kindWord === "mean" ? "Mean" : "Average"}</th>
              </tr>
            </thead>
            <tbody>
              {ordered.map((r) => (
                <tr key={r.key} class={r === featured ? "def" : setHere.has(`${r.key}|single`) || setHere.has(`${r.key}|average`) ? "now" : ""}>
                  <td>{r.type === "country" ? <Name name={r.name} iso2={r.key} /> : <b>{r.name}</b>}</td>
                  {cell(r, "single")}
                  {cell(r, "average")}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p class="foot">
          Records as of {new Date(snap.day0Iso + "T00:00:00Z").toLocaleDateString(undefined, { dateStyle: "medium", timeZone: "UTC" })}, the day before the
          competition, by the country represented when they were set. Records set here are marked New as soon as WCA Live tags them.
        </p>
      </div>
    </div>
  );
}

// ---- Live projections -------------------------------------------------------

interface Standing {
  f: { rid: number; name: string; country: string; eligible: boolean; wcaId: string | null };
  seed: number;
  attempts: number[];
  proj: number | null;
  best: number;
  done: boolean;
  need: number | "out" | "slip" | null;
  n: number;
  /** Ranked by single (best of N): one attempt under the target is enough. */
  bySingle: boolean;
  /** Best / worst possible average with 4 of 5 in. */
  range: { bpa: number; wpa: number } | null;
  /** Record set with the result the round ranks by (NR, CR, WR; not PRs). */
  tag: string | null;
}

/** How many attempts at the "To pass 1st" time it takes: all the rest, or just one in a best-of. */
const needTimes = (r: Standing) => (r.bySingle ? "once" : `× ${r.n - r.attempts.length}`);

function standingsOf(round: LiveRound, seedOf: (rid: number) => number, eligible: (iso2: string) => boolean): Standing[] {
  const fmt = round.format;
  const rows = round.results.map((x) => ({
    f: { rid: x.rid, name: x.name, country: x.iso2, eligible: eligible(x.iso2), wcaId: x.wcaId },
    seed: seedOf(x.rid),
    attempts: x.attempts.filter((v) => v !== 0),
    proj: projected(x.attempts, fmt),
    best: bestOf(x.attempts),
    done: isDone(x.attempts, fmt),
    need: null as Standing["need"],
    n: fmt.n,
    bySingle: fmt.sortBy === "single",
    range: isDone(x.attempts, fmt) ? null : possibleRange(x.attempts, fmt),
    tag: ((t) => (t && t !== "PR" ? t : null))(fmt.sortBy === "single" ? x.singleTag : x.averageTag),
  }));
  const key = (s: (typeof rows)[number]) => [s.proj ?? Infinity, s.best];
  rows.sort((a, b) => {
    const [a1, a2] = key(a), [b1, b2] = key(b);
    return a1! - b1! || a2! - b2! || a.seed - b.seed;
  });
  const leader = rows[0];
  for (const r of rows) r.need = leader && leader.proj !== null && r !== leader ? toPass(r.attempts, fmt, leader.proj, leader.attempts) : null;
  return rows;
}

function LiveTab({ model }: { model: EventModel }) {
  const round = model.finalRound;
  if (!round || round.results.length === 0)
    return <p class="muted empty">The {eventLabel(model.event)} final hasn't started on WCA Live yet.</p>;
  const eligibleSet = new Set((model.real ?? []).filter((f) => f.eligible).map((f) => f.country));
  const seedMap = new Map((model.real ?? []).map((f) => [f.rid, f.seed]));
  const rows = standingsOf(round, (rid) => seedMap.get(rid) ?? 999, (c) => eligibleSet.has(c));
  const n = round.format.n;
  const last = [...round.results].sort((a, b) => Date.parse(b.enteredAt ?? "0") - Date.parse(a.enteredAt ?? "0"))[0];
  const trimmed = (a: number[]) => {
    if (a.length < 5 || round.format.kind !== "ao5") return [];
    const v = a.map((x) => (x < 0 ? DNF_V : x));
    const ix = v.map((_, i) => i).sort((i, j) => v[i]! - v[j]! || i - j);
    return [ix[0]!, ix[4]!];
  };
  const done = rows.filter((r) => r.done).length;
  const hasRange = round.format.kind === "ao5" && round.format.sortBy === "average";
  return (
    <>
      <div class="sec-title">
        <h2>{eventLabel(model.event)} Final · live projection</h2>
        <span>
          {done} of {rows.length} done · like WCA Live's projection mode
        </span>
      </div>
      <div class="tbl scroll">
        <table>
          <thead>
            <tr>
              <th>#</th>
              <th />
              <th>Competitor</th>
              <th class="r">Seed</th>
              {Array.from({ length: n }, (_, i) => (
                <th key={i} class="r">
                  {i + 1}
                </th>
              ))}
              <th class="r">{resultWord(model) === "single" ? "Best" : "Projected"}</th>
              {hasRange && <th class="r" title="Best possible average">BPA</th>}
              {hasRange && <th class="r" title="Worst possible average">WPA</th>}
              <th class="r wrap">To pass 1st</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => {
              const tr = trimmed(r.attempts);
              return (
                <tr key={r.f.rid} class={r.attempts.length > 0 && !r.done ? "now" : ""}>
                  <td class={`pos p${i + 1}`}>{i + 1}</td>
                  <td>
                    <Arrow pos={i + 1} seed={r.seed} />
                  </td>
                  <td>
                    <Name name={r.f.name} iso2={r.f.country} short intl={!r.f.eligible} id={r.f.wcaId} />
                  </td>
                  <td class="r num muted">{r.seed < 999 ? r.seed : ""}</td>
                  {Array.from({ length: n }, (_, k) =>
                    k < r.attempts.length ? (
                      <td key={k} class={`r att${tr.includes(k) ? " trim" : ""}${last?.rid === r.f.rid && k === r.attempts.length - 1 ? " new" : ""}`}>
                        {tr.includes(k) ? `(${fmtTime(r.attempts[k])})` : fmtTime(r.attempts[k])}
                      </td>
                    ) : (
                      <td key={k} class="r muted">
                        ·
                      </td>
                    ),
                  )}
                  <td class="r">
                    <span class={`avgc${r.done ? "" : " proj"}`}>{r.proj === null ? "" : fmtR(r.proj)}</span>
                    <Tag t={r.tag} />
                  </td>
                  {hasRange && <td class="r num">{r.range ? fmtR(r.range.bpa) : ""}</td>}
                  {hasRange && <td class="r num">{r.range ? fmtR(r.range.wpa) : ""}</td>}
                  <td class="r need">
                    {r.done ? (
                      <span class="muted">done</span>
                    ) : i === 0 ? (
                      <b>leading</b>
                    ) : r.need === "out" ? (
                      <span class="muted">can't pass</span>
                    ) : r.need === "slip" ? (
                      <span class="muted">needs leader to slip</span>
                    ) : typeof r.need === "number" ? (
                      <>
                        <b>{fmtTime(r.need)}</b> <span class="muted">{needTimes(r)}</span>
                      </>
                    ) : (
                      ""
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p class="foot">
        <b>Bold</b> = final result, <i class="proj-word">blue italic</i> = projected (WCA Live's projection: mean so far, the median of 3, the middle two of 4).{" "}
        <b>To pass 1st</b> is the time needed on every remaining attempt to beat the current first-place projection.{hasRange ? " BPA / WPA = best / worst possible average once 4 attempts are in." : ""} Arrows compare with the incoming seed.
      </p>
    </>
  );
}

// ---- Live feed --------------------------------------------------------------

function Feed({ snap, live, liveId }: { snap: Snapshot; live: LiveState | null; liveId: string | null }) {
  const [open, setOpen] = useState(true);
  const [pick, setPick] = useState<string | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const [recordsOnly, setRecordsOnly] = useState(false);
  const rounds = [...(live?.rounds.values() ?? [])];
  const finals = rounds
    .filter((r) => r.isFinal && !LOG_ONLY.has(r.event) && snap.config.events.includes(r.event) && r.results.some((x) => x.attempts.some((v) => v !== 0)))
    .sort((a, b) => Number(a.finished) - Number(b.finished) || b.lastEntry - a.lastEntry);
  const round = finals.find((r) => r.id === pick) ?? finals[0];
  const [psych, setPsych] = useState<Map<number, number> | null>(null);
  useEffect(() => {
    if (!round) return setPsych(null);
    loadEvent(snap.competition, round.event).then((f) => {
      const m = new Map<number, number>();
      psychSheet(f.competitors, round.format.sortBy).forEach((c, i) => m.set(c.rid, i + 1));
      setPsych(m);
    });
  }, [round?.id]);
  const eligibleCountries = new Set(snap.eligibleCountries);
  const prev = round ? rounds.find((r) => r.event === round.event && r.number === round.number - 1) : undefined;
  const prevRank = new Map(prev?.results.map((x) => [x.rid, x.ranking ?? 999]));
  const seed = (rid: number) => prevRank.get(rid) ?? psych?.get(rid) ?? 999;
  const rows = round ? standingsOf(round, seed, (c) => eligibleCountries.has(c)) : [];
  const latest = round ? [...round.results].sort((a, b) => Date.parse(b.enteredAt ?? "0") - Date.parse(a.enteredAt ?? "0"))[0] : undefined;
  const focus = rows.find((r) => r.f.rid === (hover ?? latest?.rid));
  const focusPos = focus ? rows.indexOf(focus) + 1 : 0;
  const log = (live?.log ?? []).filter((e) => !recordsOnly || e.tags.length > 0).slice(0, 80);
  const doneCount = rows.filter((r) => r.done).length;

  return (
    <>
      <div class="feed-head">
        <h2>
          <a
            class="plink"
            href={liveId ? `https://live.worldcubeassociation.org/competitions/${liveId}` : "https://live.worldcubeassociation.org/"}
            target="_blank"
            rel="noopener"
            title="Open on WCA Live"
          >
            <span class={`dot${live?.fast ? "" : " idle"}`} />
            Live feed
          </a>
        </h2>
        <span>{live?.error ? "WCA Live unreachable, retrying" : live?.updatedAt ? `WCA Live · updated ${clock(new Date(live.updatedAt))}` : "Connecting…"}</span>
      </div>
      <div class="sub">
        <h3>
          <button type="button" class="chev" aria-expanded={open} aria-label={open ? "Collapse projected standings" : "Expand projected standings"} onClick={() => setOpen(!open)}>
            {open ? "▾" : "▸"}
          </button>
          Projected standings
        </h3>
        {finals.length > 0 ? (
          <select class="select small" value={round?.id} onChange={(e) => setPick((e.target as HTMLSelectElement).value)} aria-label="Final">
            {finals.map((r) => (
              <option key={r.id} value={r.id}>
                {eventLabel(r.event)} Final{r.finished ? " (done)" : ""}
              </option>
            ))}
          </select>
        ) : (
          <span>No final in progress</span>
        )}
      </div>
      {open && round && (
        <>
          <div class="tower">
            {rows.slice(0, 12).map((r, i) => (
              <div
                key={r.f.rid}
                class={`trow${r.attempts.length && !r.done ? " up-now" : ""}${focus === r ? " hov" : ""}`}
                onMouseEnter={() => setHover(r.f.rid)}
                onClick={() => setHover(r.f.rid)}
              >
                <span class={`pos p${i + 1}`}>{i + 1}</span>
                <Arrow pos={i + 1} seed={r.seed} compact />
                <span class="who">
                  <Flag iso2={r.f.country} name={r.f.country} />
                  <b class="sc">{shortName(r.f.name)}</b>
                  <Tag t={r.tag} />
                </span>
                <span class="pips">
                  {Array.from({ length: r.n }, (_, k) => (
                    <span key={k} class={`pip${k < r.attempts.length ? " d" : ""}`} />
                  ))}
                </span>
                <span class={`avg${r.done ? "" : " proj"}`}>{r.proj === null ? "" : fmtR(r.proj)}</span>
              </div>
            ))}
          </div>
          <div class="more">
            Top {Math.min(12, rows.length)} of {rows.length} · {doneCount} done · arrows vs incoming seed
          </div>
          {focus && (
            <div class="hover">
              <div class="h1">
                <b>
                  <span class="sc">{shortName(focus.f.name)}</span> · seed #{focus.seed} · {ordinal(focusPos)} now
                </b>
                <span class="muted">
                  {focus.attempts.length} of {focus.n}
                </span>
              </div>
              <div class="h2">
                <span>{focus.attempts.map((v) => fmtTime(v)).join("  ")}</span>
                <span>
                  projected <strong>{fmtR(focus.proj)}</strong>
                </span>
              </div>
              <div class="h2">
                <span>
                  To pass 1st:{" "}
                  <strong>
                    {focus.done ? "done" : focusPos === 1 ? "leading" : focus.need === "out" ? "can't pass" : focus.need === "slip" ? "needs leader to slip" : typeof focus.need === "number" ? `${fmtTime(focus.need)} ${needTimes(focus)}` : "—"}
                  </strong>
                </span>
                {focus.range && (
                  <span>
                    BPA <strong>{fmtR(focus.range.bpa)}</strong> · WPA <strong>{fmtR(focus.range.wpa)}</strong>
                  </span>
                )}
              </div>
            </div>
          )}
        </>
      )}
      {!open && <div class="collapsed-note">{round ? `${eventLabel(round.event)} Final · ${doneCount} of ${rows.length} done` : "No final in progress"}</div>}
      <div class="sub sub-log">
        <h3>Results</h3>
        <label class="toggle small">
          <input type="checkbox" checked={recordsOnly} onChange={(e) => setRecordsOnly((e.target as HTMLInputElement).checked)} />
          Records & PRs only
        </label>
      </div>
      <div class="log">
        {log.length === 0 && <div class="collapsed-note">{live?.loading ? "Loading results…" : "No results yet."}</div>}
        {log.map((e, i) => (
          <LogRow key={e.key} e={e} fresh={i === 0 && Date.now() - e.at < 120_000} />
        ))}
      </div>
    </>
  );
}

const tagClass = (t: string) => (t === "PR" ? "pr" : t === "NR" ? "nr" : t === "WR" ? "wr" : "cr");
const Tag = ({ t }: { t?: string | null }) => (t ? <span class={`tag ${tagClass(t)}`}>{t}</span> : null);

function LogRow({ e, fresh }: { e: LogEntry; fresh: boolean }) {
  // Each record pill sits next to the value it's for: the single's next to that
  // attempt, the average's next to the average.
  const mainIsAverage = e.kind === "result" && e.format.sortBy === "average" && e.value === e.average;
  const mainTag = e.kind === "attempt" ? e.singleTag : mainIsAverage ? e.averageTag : e.singleTag;
  const bestAt = e.kind === "result" && mainIsAverage && e.singleTag ? e.attempts.indexOf(e.best!) : -1;
  const what =
    e.kind === "attempt"
      ? `attempt ${e.attempt}`
      : e.format.sortBy === "single"
        ? "single"
        : e.format.kind === "mo3"
          ? "mean"
          : "avg";
  const right =
    e.kind === "attempt" ? (
      e.average ? (
        <>
          {resultLabel(e)} {fmtResult(e.event, e.average)}
          <Tag t={e.averageTag} />
        </>
      ) : e.projected !== undefined && e.projected !== null ? (
        `projected ${fmtR(e.projected)}`
      ) : (
        ""
      )
    ) : (
      <>
        {e.attempts
          .map((v, i) => [v, i] as const)
          .filter(([v]) => v !== 0)
          .map(([v, i], k) => (
            <Fragment key={i}>
              {k > 0 && " "}
              {fmtResult(e.event, v)}
              {i === bestAt && <Tag t={e.singleTag} />}
            </Fragment>
          ))}
        {!mainIsAverage && e.averageTag && e.average ? (
          <>
            {" · "}
            {resultLabel(e)} {fmtResult(e.event, e.average)}
            <Tag t={e.averageTag} />
          </>
        ) : null}
      </>
    );
  return (
    <div class={`entry${fresh ? " fresh" : ""}`}>
      <div class="e1">
        <span class="who">
          <Flag iso2={e.iso2} name={e.iso2} />
          {plainName(e.name)}
        </span>
        <span class="res">
          {fmtResult(e.event, e.value)}
          <Tag t={mainTag} />
        </span>
      </div>
      <div class="e2">
        <span>
          {eventLabel(e.event)} {roundName(e.round, e.of)} · {what} · {clock(new Date(e.at))}
          {e.corrected ? " · corrected" : ""}
        </span>
        <span class="att">{right}</span>
      </div>
    </div>
  );
}

const resultLabel = (e: LogEntry) => (e.format.kind === "mo3" ? "mean" : "avg");
