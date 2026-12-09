// Builds the frozen data the championship dashboard loads: registrants, their
// recent solves and PRs per event, titles (for the stars), the competition's
// rounds and schedule, and past champions. One file per event plus an index,
// in public/oc-data/<competition>/ (committed; public/data is rebuilt in CI).
//
//   npx tsx pipeline/oc-snapshot.ts                       (OC2026)
//   COMP=SpanishChampionship2026 npx tsx pipeline/oc-snapshot.ts   (test config)

import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readTsv, scanTsv } from "./tsv.ts";

/** Per-competition setup: who can win, and which championships the history tab shows. */
interface CompConfig {
  /** Championship type whose rules decide who can win here: "_Oceania", "ES"... */
  eligible: string;
  /** Short label for that title ("Oceanic"). */
  title: string;
  /** Region whose record holders get the cards on the Records tab: a continent id ("_Oceania") or country iso2. */
  recordRegion: string;
  recordTag: string;
  /** History table columns: championship type and label. */
  history: { type: string; label: string }[];
  /** Events with a final on the main stage (others only show in the results log). */
  events: string[];
}

const MAIN_EVENTS = ["333", "222", "444", "555", "666", "777", "333bf", "333oh", "clock", "minx", "pyram", "skewb", "sq1"];
const CONFIGS: Record<string, CompConfig> = {
  OC2026: {
    eligible: "_Oceania",
    title: "Oceanic",
    recordRegion: "_Oceania",
    recordTag: "OcR",
    history: [
      { type: "_Oceania", label: "Oceanic" },
      { type: "AU", label: "Australian" },
      { type: "NZ", label: "New Zealand" },
    ],
    events: MAIN_EVENTS,
  },
  // Test stand-in: Spanish nationals, where only Spanish citizens can win.
  SpanishChampionship2026: {
    eligible: "ES",
    title: "Spanish",
    recordRegion: "ES",
    recordTag: "NR",
    history: [
      { type: "ES", label: "Spanish" },
      { type: "_Europe", label: "European" },
    ],
    events: MAIN_EVENTS,
  },
  // Second test stand-in, recorded the same weekend.
  MalaysiaCubeChampionship2026: {
    eligible: "MY",
    title: "Malaysian",
    recordRegion: "MY",
    recordTag: "NR",
    history: [
      { type: "MY", label: "Malaysian" },
      { type: "_Asia", label: "Asian" },
    ],
    events: MAIN_EVENTS,
  },
  // Ad hoc look at a live competition (feed check).
  KoreanChampionship2026: {
    eligible: "KR",
    title: "Korean",
    recordRegion: "KR",
    recordTag: "NR",
    history: [
      { type: "KR", label: "Korean" },
      { type: "_Asia", label: "Asian" },
    ],
    events: MAIN_EVENTS,
  },
  // Demo for the commentators: last European Championship, as of the day before it.
  Euro2026: {
    eligible: "_Europe",
    title: "European",
    recordRegion: "_Europe",
    recordTag: "ER",
    history: [{ type: "_Europe", label: "European" }],
    events: MAIN_EVENTS,
  },
};

const COMP = process.env.COMP ?? "OC2026";
const EXPORT_DIR = process.env.WCA_EXPORT_DIR ?? ".cache/tsv";
const OUT_DIR = join(process.env.OUT_DIR ?? "public/oc-data", COMP);
const SOLVES = 100;
const found = CONFIGS[COMP];
if (!found) throw new Error(`No dashboard config for ${COMP}`);
const config: CompConfig = found;

const table = (name: string) => join(EXPORT_DIR, `WCA_export_${name}.tsv`);
const dayOf = (y: number, m: number, d: number) => Math.floor(Date.UTC(y, m - 1, d) / 86_400_000);
const isoToDay = (iso: string) => {
  const [y, m, d] = iso.split("-").map(Number);
  return dayOf(y!, m!, d!);
};
const log = (msg: string) => console.log(`[${(performance.now() / 1000).toFixed(1)}s] ${msg}`);

async function getJson(url: string, init?: RequestInit): Promise<any> {
  const res = await fetch(url, init);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return res.json();
}

async function main() {
  // ---- The competition (WCIF) ----
  const wcif = await getJson(`https://www.worldcubeassociation.org/api/v0/competitions/${COMP}/wcif/public`);
  const startDate: string = wcif.schedule.startDate;
  const day0 = isoToDay(startDate) - 1; // solves are aged from the day before the competition
  const registrants = (wcif.persons as any[]).filter((p) => p.registration?.status === "accepted" && p.registration.isCompeting);
  log(`${wcif.name}: ${registrants.length} competitors`);

  // WCA Live id, for live results.
  let liveId: string | null = null;
  try {
    const short = wcif.name.replace(/\s+\d{4}$/, "");
    const j = await getJson("https://live.worldcubeassociation.org/api", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        query: `query($f: String) { competitions(filter: $f, limit: 20) { id wcaId } }`,
        variables: { f: short },
      }),
    });
    liveId = j.data.competitions.find((c: any) => c.wcaId === COMP)?.id ?? null;
  } catch (e) {
    log(`WCA Live lookup failed: ${(e as Error).message}`);
  }
  log(`WCA Live id: ${liveId ?? "not found"}`);

  const rounds: Record<string, unknown[]> = {};
  for (const ev of wcif.events as any[]) {
    rounds[ev.id] = ev.rounds.map((r: any) => ({
      id: r.id,
      format: r.format,
      advance: r.advancementCondition ?? null,
      cutoff: r.cutoff ?? null,
      timeLimit: r.timeLimit ?? null,
    }));
  }
  const schedule: { code: string; start: string; end: string; room: string }[] = [];
  for (const v of wcif.schedule.venues)
    for (const room of v.rooms)
      for (const a of room.activities)
        if (!a.activityCode.startsWith("other")) schedule.push({ code: a.activityCode, start: a.startTime, end: a.endTime, room: room.name });
  schedule.sort((a, b) => a.start.localeCompare(b.start));
  const timezone: string = wcif.schedule.venues[0]?.timezone ?? "UTC";

  // ---- Small export tables ----
  const countries = new Map<string, { iso2: string; continent: string; name: string }>();
  await readTsv(table("countries"), (c, k) => countries.set(c[k.id!]!, { iso2: c[k.iso2!]!, continent: c[k.continent_id!]!, name: c[k.name!]! }));
  const iso2Continent = new Map([...countries.values()].map((c) => [c.iso2, c.continent]));
  const eligibleIso2 = new Map<string, Set<string>>();
  await readTsv(table("eligible_country_iso2s_for_championship"), (c, k) => {
    const t = c[k.championship_type!]!;
    if (!eligibleIso2.has(t)) eligibleIso2.set(t, new Set());
    eligibleIso2.get(t)!.add(c[k.eligible_country_iso2!]!);
  });
  /** Whether someone from this country can win a championship of this type. */
  const canWin = (type: string, iso2: string) =>
    type === "world" ||
    (type.startsWith("_") ? iso2Continent.get(iso2) === type : eligibleIso2.get(type)?.has(iso2) ?? type === iso2);

  const comps = new Map<string, { name: string; day: number }>();
  await readTsv(table("competitions"), (c, k) =>
    comps.set(c[k.id!]!, { name: c[k.name!]!, day: dayOf(Number(c[k.year!]), Number(c[k.month!]), Number(c[k.day!])) }),
  );
  const championships = new Map<string, string[]>(); // competition -> types
  await readTsv(table("championships"), (c, k) => {
    const id = c[k.competition_id!]!;
    if (!championships.has(id)) championships.set(id, []);
    championships.get(id)!.push(c[k.championship_type!]!);
  });

  const persons = new Map<string, { name: string; iso2: string }>();
  await readTsv(table("persons"), (c, k) => {
    if (c[k.sub_id!] === "1") persons.set(c[k.wca_id!]!, { name: c[k.name!]!, iso2: countries.get(c[k.country_id!]!)?.iso2 ?? "" });
  });
  // Registration is live and the export is up to a day old: a competitor's
  // current name (after a name change, say) wins everywhere it shows.
  for (const p of registrants) {
    const known = p.wcaId && persons.get(p.wcaId);
    if (known) known.name = p.name;
  }

  // ---- Results up to day 0: registrants' rounds, championship finals, records, PRs ----
  // Only competitions that started by day 0 count, so a past competition (a demo)
  // sees the world as it was the day before it.
  const want = new Set(registrants.map((p) => p.wcaId).filter(Boolean) as string[]);
  const compDay = new Map([...comps].map(([id, c]) => [id, c.day]));
  const iso2Of = new Map([...countries].map(([id, c]) => [id, c.iso2]));
  type Row = { id: number; comp: string; round: string; event: string; person: string; format: string; best: number; average: number; pos: number; iso2: string };
  const mine: Row[] = [];
  const finals: Row[] = [];
  const FINAL_ROUNDS = new Set(["f", "c"]);
  // Records as of day 0, by the country represented at the time: kind|event|region.
  type Rec = { value: number; holders: Map<string, string> }; // person -> iso2
  const records = new Map<string, Rec>();
  const bump = (key: string, value: number, person: string, iso2: string) => {
    const r = records.get(key);
    if (!r || value < r.value) records.set(key, { value, holders: new Map([[person, iso2]]) });
    else if (value === r.value) r.holders.set(person, iso2);
  };
  await scanTsv(
    table("results"),
    ["id", "pos", "best", "average", "competition_id", "round_type_id", "event_id", "person_id", "format_id", "person_country_id"],
    (r) => {
      const day = r.lookup(4, compDay);
      if (day === undefined || day > day0) return;
      const person = r.str(7);
      const event = r.str(6);
      const best = r.int(2);
      const average = r.int(3);
      const iso2 = r.lookup(9, iso2Of) ?? "";
      const continent = iso2Continent.get(iso2);
      for (const [kind, v] of [["single", best], ["average", average]] as const) {
        if (v <= 0) continue;
        bump(`${kind}|${event}|${iso2}`, v, person, iso2);
        if (continent) bump(`${kind}|${event}|${continent}`, v, person, iso2);
      }
      const comp = r.str(4);
      const isMine = want.has(person);
      const isFinal = championships.has(comp) && FINAL_ROUNDS.has(r.str(5));
      if (!isMine && !isFinal) return;
      const row: Row = { id: r.int(0), pos: r.int(1), best, average, comp, round: r.str(5), event, person, format: r.str(8), iso2 };
      if (isFinal) finals.push(row);
      if (isMine) mine.push(row);
    },
  );
  const prs = new Map<string, { single?: number; average?: number }>(); // `${wcaId}|${event}`
  for (const r of mine) {
    const key = `${r.person}|${r.event}`;
    const cur = prs.get(key) ?? {};
    if (r.best > 0 && (!cur.single || r.best < cur.single)) cur.single = r.best;
    if (r.average > 0 && (!cur.average || r.average < cur.average)) cur.average = r.average;
    prs.set(key, cur);
  }
  log(`${mine.length} rounds for registrants, ${finals.length} championship final results, ${records.size} records (as of ${new Date(day0 * 86_400_000).toISOString().slice(0, 10)})`);

  const roundRank = new Map<string, number>();
  await readTsv(table("round_types"), (c, k) => roundRank.set(c[k.id!]!, Number(c[k.rank!])));
  const attemptsOf = new Map<number, number[]>();
  for (const r of mine) attemptsOf.set(r.id, []);
  await scanTsv(table("result_attempts"), ["value", "attempt_number", "result_id"], (r) => {
    const a = attemptsOf.get(r.int(2));
    if (a) a[r.int(1) - 1] = r.int(0);
  });
  log("attempts loaded");

  // ---- Champions per championship, event ----
  type Champ = { comp: string; name: string; year: number; person: string; personName: string; iso2: string; result: number; kind: "single" | "average" };
  const champions = new Map<string, Champ[]>(); // `${type}|${event}`
  const byCompEvent = new Map<string, Row[]>();
  for (const f of finals) {
    const key = `${f.comp}|${f.event}`;
    if (!byCompEvent.has(key)) byCompEvent.set(key, []);
    byCompEvent.get(key)!.push(f);
  }
  for (const [key, rows] of byCompEvent) {
    const [comp, event] = key.split("|") as [string, string];
    rows.sort((a, b) => a.pos - b.pos);
    for (const type of championships.get(comp) ?? []) {
      const w = rows.find((r) => r.best > 0 && canWin(type, r.iso2));
      if (!w) continue;
      const c = comps.get(comp)!;
      const kind = w.format === "a" || w.format === "m" ? "average" : "single";
      const k = `${type}|${event}`;
      if (!champions.has(k)) champions.set(k, []);
      champions.get(k)!.push({
        comp,
        name: c.name,
        year: new Date(c.day * 86_400_000).getUTCFullYear(),
        person: w.person,
        personName: persons.get(w.person)?.name ?? w.person,
        iso2: w.iso2,
        result: kind === "average" ? w.average : w.best,
        kind,
      });
    }
  }
  for (const list of champions.values()) list.sort((a, b) => b.year - a.year || a.comp.localeCompare(b.comp));

  /** Stars: titles in this event at the highest tier they've won (own continent / own country). */
  const starsOf = (wcaId: string, iso2: string, event: string) => {
    const count = (pred: (type: string) => boolean) => {
      let n = 0;
      for (const [k, list] of champions) {
        const [type, ev] = k.split("|");
        if (ev === event && pred(type!)) n += list.filter((c) => c.person === wcaId).length;
      }
      return n;
    };
    const continent = iso2Continent.get(iso2);
    const world = count((t) => t === "world");
    if (world) return { tier: "world", n: world };
    const cont = count((t) => t === continent);
    if (cont) return { tier: "continent", n: cont };
    const nat = count((t) => t === iso2);
    if (nat) return { tier: "national", n: nat };
    return undefined;
  };

  // ---- Per event files ----
  rmSync(OUT_DIR, { recursive: true, force: true });
  mkdirSync(OUT_DIR, { recursive: true });
  const order = (a: Row, b: Row) => comps.get(a.comp)!.day - comps.get(b.comp)!.day || (roundRank.get(a.round) ?? 0) - (roundRank.get(b.round) ?? 0);
  const byPersonEvent = new Map<string, Row[]>();
  for (const r of mine) {
    const key = `${r.person}|${r.event}`;
    if (!byPersonEvent.has(key)) byPersonEvent.set(key, []);
    byPersonEvent.get(key)!.push(r);
  }

  const people = registrants.map((p) => ({
    rid: p.registrantId as number,
    id: (p.wcaId as string | null) ?? null,
    name: p.name as string,
    country: p.countryIso2 as string,
    photo: (p.avatar?.url as string | undefined) && !/missing_avatar/.test(p.avatar.url) ? (p.avatar.url as string) : null,
    events: p.registration.eventIds as string[],
  }));

  for (const event of Object.keys(rounds)) {
    const entries = people
      .filter((p) => p.events.includes(event))
      .map((p) => {
        const rows = p.id ? (byPersonEvent.get(`${p.id}|${event}`) ?? []).sort(order) : [];
        // Newest SOLVES solves (DNFs kept, DNS and skipped attempts dropped), oldest first.
        const solves: number[] = [];
        const ages: number[] = [];
        for (let i = rows.length - 1; i >= 0 && solves.length < SOLVES; i--) {
          const r = rows[i]!;
          const a = attemptsOf.get(r.id) ?? [];
          const age = day0 - comps.get(r.comp)!.day;
          for (let j = a.length - 1; j >= 0 && solves.length < SOLVES; j--) {
            const v = a[j];
            if (v === undefined || v === 0 || v === -2) continue;
            solves.push(v);
            ages.push(Math.max(0, age));
          }
        }
        solves.reverse();
        ages.reverse();
        const pr = p.id ? prs.get(`${p.id}|${event}`) : undefined;
        return {
          rid: p.rid,
          ...(pr?.single ? { prs: pr.single } : {}),
          ...(pr?.average ? { pra: pr.average } : {}),
          ...(p.id ? { stars: starsOf(p.id, p.country, event) } : {}),
          solves,
          ages,
        };
      });
    writeFileSync(join(OUT_DIR, `${event}.json`), JSON.stringify({ event, competitors: entries }));
  }

  // Photos for history people who aren't competing.
  const photoOf = new Map(people.filter((p) => p.id).map((p) => [p.id!, p.photo]));
  const fetchPhoto = async (id: string) => {
    if (photoOf.has(id)) return photoOf.get(id) ?? null;
    try {
      const j = await getJson(`https://www.worldcubeassociation.org/api/v0/persons/${id}`);
      const url: string | undefined = j.person?.avatar?.url;
      const photo = url && !/missing_avatar/.test(url) ? url : null;
      photoOf.set(id, photo);
      return photo;
    } catch {
      return null;
    }
  };

  // Championship history: each column's champions, newest first, and a photo of the defending one.
  const history: Record<string, unknown> = {};
  for (const event of config.events) {
    const cols = [];
    for (const h of config.history) {
      const list = (champions.get(`${h.type}|${event}`) ?? []).map((c) => ({
        year: c.year,
        comp: c.comp,
        compName: c.name,
        id: c.person,
        name: c.personName,
        country: c.iso2,
        result: c.result,
        kind: c.kind,
      }));
      cols.push({ type: h.type, label: h.label, champions: list, photo: list[0] ? await fetchPhoto(list[0].id) : null });
    }
    history[event] = { columns: cols };
  }

  // Records (as of day 0) for every country and continent represented here.
  const countryNames = new Map([...countries.values()].map((c) => [c.iso2, c.name]));
  const continentNames = new Map<string, string>();
  await readTsv(table("continents"), (c, k) => continentNames.set(c[k.id!]!, c[k.name!]!));
  const here = [...new Set(people.map((p) => p.country))];
  const regions = [
    ...[...new Set(here.map((c) => iso2Continent.get(c)).filter((c): c is string => !!c))].map((key) => ({ key, name: continentNames.get(key) ?? key, type: "continent" })),
    ...here.map((key) => ({ key, name: countryNames.get(key) ?? key, type: "country" })),
  ];
  const recordOut: Record<string, unknown> = {};
  for (const event of config.events) {
    const rows = [];
    for (const r of regions) {
      const cell = (kind: string) => {
        const rec = records.get(`${kind}|${event}|${r.key}`);
        if (!rec) return null;
        return { value: rec.value, holders: [...rec.holders].map(([id, iso2]) => ({ id, name: persons.get(id)?.name ?? id, country: iso2 })) };
      };
      const single = cell("single");
      const average = cell("average");
      if (single || average) rows.push({ ...r, single, average });
    }
    // Photos for the featured region's holders (the record cards).
    const featured = rows.find((r) => r.key === config.recordRegion);
    for (const kind of ["single", "average"] as const) {
      const c = featured?.[kind];
      if (c) for (const h of c.holders) (h as { photo?: string | null }).photo = await fetchPhoto(h.id);
    }
    recordOut[event] = rows;
  }

  const index = {
    competition: COMP,
    name: wcif.name,
    startDate,
    days: wcif.schedule.numberOfDays,
    timezone,
    day0Iso: new Date(day0 * 86_400_000).toISOString().slice(0, 10),
    liveId,
    builtAt: new Date().toISOString(),
    config: { eligible: config.eligible, title: config.title, recordTag: config.recordTag, events: config.events },
    eligibleCountries: [...new Set(people.map((p) => p.country))].filter((c) => canWin(config.eligible, c)),
    rounds,
    schedule,
    people,
    history,
    records: recordOut,
    recordRegion: config.recordRegion,
    countryContinents: Object.fromEntries(here.map((c) => [c, iso2Continent.get(c) ?? ""])),
  };
  writeFileSync(join(OUT_DIR, "index.json"), JSON.stringify(index));
  log(`wrote ${OUT_DIR}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
