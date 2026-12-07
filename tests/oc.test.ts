import { describe, expect, it } from "vitest";
import { fmtTime, parseTime, shortName, pct } from "../src/oc/format";
import { averageOf, DNF_V, formatOf, simulate, type ModelInput } from "../src/oc/model";
import { attemptOrder, colorSlots, isDone, possibleRange, projected, roundMarks, roundProgress, settled, settleWins, toPass } from "../src/oc/projection";
import { pickFacts } from "../src/oc/data";
import { diff, type LiveRound } from "../src/oc/live";

describe("time input", () => {
  it("reads digits like WCA Live", () => {
    expect(parseTime("571")).toBe(571);
    expect(parseTime("10234")).toBe(6234);
    expect(fmtTime(parseTime("10234"))).toBe("1:02.34");
    expect(parseTime("d")).toBe(-1);
    expect(parseTime("/")).toBe(-1);
    expect(parseTime("5.71")).toBe(571);
    expect(parseTime("1:02.34")).toBe(6234);
    expect(parseTime("abc")).toBeNull();
    expect(parseTime("0")).toBeNull();
  });
  it("formats", () => {
    expect(fmtTime(-1)).toBe("DNF");
    expect(fmtTime(59999)).toBe("9:59.99");
    expect(fmtTime(6000)).toBe("1:00.00");
    expect(shortName("Liam James Smith (李)")).toBe("L. James Smith");
    expect(pct(0.0004)).toBe("<0.1%");
    expect(pct(0.4)).toBe("40%");
  });
});

describe("averages", () => {
  it("ao5 trims and handles DNFs", () => {
    expect(averageOf([500, 600, 700, 800, 900], 5, "ao5")).toBe(700);
    expect(averageOf([500, 600, 700, 800, DNF_V], 5, "ao5")).toBe(700);
    expect(averageOf([500, DNF_V, 700, 800, DNF_V], 5, "ao5")).toBe(DNF_V);
    expect(averageOf([500, 600, 700], 3, "mo3")).toBe(600);
    expect(averageOf([500, DNF_V, 700], 3, "mo3")).toBe(DNF_V);
  });
});

describe("projection", () => {
  const a = formatOf("a");
  it("follows WCA Live's projection", () => {
    expect(projected([600], a)).toBe(600);
    expect(projected([600, 700], a)).toBe(650);
    expect(projected([600, 900, 700], a)).toBe(700);
    expect(projected([600, 900, 700, 650], a)).toBe(675);
    expect(projected([600, 900, 700, 650, 500], a)).toBe(650);
    expect(projected([600, -1], a)).toBe(DNF_V);
    expect(projected([], a)).toBeNull();
    expect(projected([800, 700], formatOf("m"))).toBe(750);
    expect(projected([800, -1, 700], formatOf("5"))).toBe(700);
  });
  it("finds the time to pass first", () => {
    // 600 700 so far; needs x on 3 attempts so trimmed mean < 650.
    const need = toPass([600, 700], a, 650);
    expect(typeof need).toBe("number");
    const x = need as number;
    expect(averageOf([600, 700, x, x, x], 5, "ao5")).toBeLessThan(650);
    expect(averageOf([600, 700, x + 1, x + 1, x + 1], 5, "ao5")).toBeGreaterThanOrEqual(650);
    expect(toPass([-1, -1], a, 650)).toBe("out");
    expect(toPass([600, 600, 600, 600, 600], a, 650)).toBeNull();
  });
  it("says 'needs leader to slip' unless mathematically out", () => {
    // Megaminx: second place's best possible 34.00 can't beat the leader's
    // projection 33.00, but two leader DNFs would still let them win.
    expect(toPass([3400, 3400, 3400, 3400], a, 3300, [3300, 3300, 3300])).toBe("slip");
    // Leader on 4 of 5: their worst possible is 33.00, so it's over.
    expect(toPass([3400, 3400, 3400, 3400], a, 3300, [3300, 3300, 3300, 3300])).toBe("out");
    // A tie with the leader's worst isn't passing.
    expect(toPass([3300, 3300, 3300, 3300], a, 3200, [3200, 3300, 3300, 3300])).toBe("out");
  });
  it("knows when a cutoff ends a round", () => {
    const f = formatOf("m", { numberOfAttempts: 1, attemptResult: 30000 });
    expect(isDone([31000], f)).toBe(true);
    expect(isDone([29000], f)).toBe(false);
  });
});

describe("profile facts", () => {
  it("handles missing and partial facts", () => {
    expect(pickFacts(undefined, "333")).toEqual([]);
    expect(pickFacts({}, "333")).toEqual([]);
    expect(pickFacts({ general: ["g1"] }, "333")).toEqual(["g1"]);
    expect(pickFacts({ events: { "333": ["e1"] } }, "333")).toEqual(["e1"]);
    expect(pickFacts({ events: { "222": ["e1"] } }, "333")).toEqual([]);
    expect(pickFacts({ general: ["g1", "g2", "g3"], events: { "333": ["e1"] } }, "333")).toEqual(["g1", "g2", "e1"]);
    expect(pickFacts({ general: ["g1"], events: { "333": ["e1", "e2", "e3", "e4"] } }, "333")).toEqual(["e1", "e2", "e3"]);
    expect(pickFacts({ general: ["", "  ", "g3"], events: { "333": ["", "e2"] } }, "333")).toEqual(["g3", "e2"]);
  });
});

describe("simulation", () => {
  const solves = (base: number) => Array.from({ length: 50 }, (_, i) => base + (i % 7) * 20);
  const mk = (rid: number, base: number, eligible = true, fixed: (number | null)[] = []): ModelInput => ({
    rid,
    eligible,
    solves: solves(base),
    ages: solves(base).map(() => 10),
    fixed,
    pr: base + 30,
  });
  const fmt = formatOf("a");

  it("is deterministic for the same seed", () => {
    const inputs = [mk(1, 600), mk(2, 620), mk(3, 640)];
    expect(simulate(inputs, fmt, 2000, 7).win).toEqual(simulate(inputs, fmt, 2000, 7).win);
  });
  it("wins sum to one and favour the faster competitor", () => {
    const r = simulate([mk(1, 600), mk(2, 620), mk(3, 700)], fmt, 5000, 1);
    expect(r.win.reduce((t, x) => t + x, 0)).toBeCloseTo(1, 6);
    expect(r.win[0]!).toBeGreaterThan(r.win[1]!);
    expect(r.win[2]!).toBeLessThan(0.01);
  });
  it("leaves ineligible competitors out", () => {
    const r = simulate([mk(1, 500, false), mk(2, 620), mk(3, 640)], fmt, 2000, 1);
    expect(Number.isNaN(r.win[0]!)).toBe(true);
    expect(r.win[1]! + r.win[2]!).toBeCloseTo(1, 6);
  });
  it("gives the whole win to a finished leader nobody can catch", () => {
    const done = [400, 400, 400, 400, 400];
    const r = simulate([mk(1, 600, true, done), mk(2, 600, true, [700, 700, 700, 700, 700])], fmt, 1000, 3);
    expect(r.win[0]).toBe(1);
  });
});

describe("live feed entries", () => {
  const round = (attempts: number[], best: number, average: number, singleTag: string | null = null, averageTag: string | null = null) =>
    ({
      id: "1", event: "sq1", number: 2, of: 2, isFinal: true, open: true, finished: false, numEntered: 1, numResults: 1,
      format: formatOf("a", null), fetchedAt: 0, lastEntry: 0,
      results: [{ rid: 1, wcaId: null, name: "X", iso2: "KR", attempts, best, average, ranking: null, singleTag, averageTag, advancing: false, enteredAt: null }],
    }) as LiveRound;
  it("logs a whole result entered at once as one entry, single PR kept", () => {
    const out = diff(round([], 0, 0), round([613, 706, 674, 673, 739], 613, 684, "PR", "PR"), false);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ kind: "result", value: 684, best: 613, singleTag: "PR", averageTag: "PR" });
  });
  it("logs attempts entered one at a time separately, pills on their own values", () => {
    const steps: [number[], number, number, string | null, string | null][] = [
      [[900], 900, 0, null, null],
      [[900, 700], 700, 0, "PR", null],
      [[900, 700, 800], 700, 0, "PR", null],
      [[900, 700, 800, 850], 700, 0, "PR", null],
      [[900, 700, 800, 850, 820], 700, 823, "PR", "PR"],
    ];
    let prev: LiveRound | undefined = round([], 0, 0);
    const all = steps.flatMap((s) => {
      const next = round(...s);
      const out = diff(prev, next, false);
      prev = next;
      return out;
    });
    expect(all.map((e) => [e.kind, e.attempt, e.singleTag ?? null, e.averageTag ?? null])).toEqual([
      ["attempt", 1, null, null],
      ["attempt", 2, "PR", null],
      ["attempt", 3, null, null],
      ["attempt", 4, null, null],
      ["attempt", 5, null, "PR"],
    ]);
  });
});

describe("to pass 1st, best of 5", () => {
  it("needs one single just under the leader's best, whatever is left", () => {
    const bo5 = formatOf("5", null);
    expect(toPass([2375, -1], bo5, 2270)).toBe(2269);
    expect(toPass([2375, -1, 2405, 2400], bo5, 2270)).toBe(2269);
    expect(projected([2375, -1, 2269], bo5)).toBe(2269);
  });
});

describe("win-chance line progress", () => {
  const mo3 = formatOf("m");
  it("keeps moving when a second group hasn't started", () => {
    // 7x7 at Spain: 14 of 23 started, a few on attempt 3.
    const field = [
      ...Array.from({ length: 5 }, () => [12950, 13000, 13100]),
      ...Array.from({ length: 9 }, () => [14000, 14100, 0]),
      ...Array.from({ length: 9 }, () => [0, 0, 0]),
    ];
    const p = roundProgress(field, mo3);
    expect(p.kAll).toBe(0);
    expect(p.x).toBeCloseTo((5 * 3 + 9 * 2) / 23);
  });
  it("counts a missed cutoff as finished", () => {
    const ao5 = formatOf("a", { numberOfAttempts: 2, attemptResult: 6000 });
    const p = roundProgress([[7000, 7100, 0, 0, 0], [5000, 5100, 5200, 0, 0]], ao5);
    expect(p.kAll).toBe(3);
    expect(p.x).toBe(4);
  });
  it("reaches the end when everyone is done", () => {
    const p = roundProgress([[1, 2, 3], [4, 5, 6]], mo3);
    expect(p).toEqual({ kAll: 3, x: 3 });
  });
});

describe("settled wins", () => {
  const ao5 = formatOf("a");
  it("isn't clinched while the second can still pass", () => {
    // Square-1 at Spain, 10:11: leader 4 done (7.13 projected), second 3 done, needs two 5.26s.
    const s = settled([{ rid: 1, attempts: [605, 845, 734, 692, 0] }, { rid: 2, attempts: [906, 845, 766, 0, 0] }], ao5);
    expect(s.clinched).toBeNull();
    expect(s.alive).toEqual(new Set([1, 2]));
  });
  it("clinches when nobody can pass", () => {
    const s = settled([{ rid: 1, attempts: [605, 845, 734, 692, 708] }, { rid: 2, attempts: [943, 767, 1223, 726, 0] }], ao5);
    expect(s.clinched).toBe(1);
    expect(s.alive).toEqual(new Set([1]));
  });
  it("keeps 100% and 0% for settled outcomes only", () => {
    const inputs = [
      { rid: 1, eligible: true, solves: [], ages: [], fixed: [605, 845, 734, 692, null] },
      { rid: 2, eligible: true, solves: [], ages: [], fixed: [906, 845, 766, null, null] },
      { rid: 3, eligible: true, solves: [], ages: [], fixed: [2000, 2100, 2200, 2300, null] },
    ];
    const r = settleWins({ rids: [1, 2, 3], win: [1, 0, 0], q10: [], q50: [], q90: [], prChance: [], sims: 10000, ms: 0 }, inputs, ao5);
    expect(r.win[0]).toBeLessThan(1);
    expect(r.win[1]).toBeGreaterThan(0);
    expect(r.win[2]).toBe(0);
  });
});

describe("attempt order", () => {
  const ao5 = formatOf("a", null);
  const row = (rid: number, n: number, at: number | null, seed: number) => ({ rid, attempts: Array.from({ length: 5 }, (_, i) => (i < n ? 1000 : 0)), enteredAt: at, seed });

  it("places a finished early group before a later one (golf-style tee times)", () => {
    // Group A (seeds 3, 4) finished at t=600s; group B (seeds 1, 2) on attempt 2 at t=900s.
    const rows = [row(1, 2, 900_000, 1), row(2, 2, 905_000, 2), row(3, 5, 600_000, 3), row(4, 5, 610_000, 4)];
    const o = attemptOrder(rows, [], 60_000, 1e6);
    expect(o.length).toBe(14);
    expect(o.slice(0, 10).every(([rid]) => rid >= 3)).toBe(true);
    // Within a group, attempt by attempt, lowest seed first on ties.
    expect(o.slice(0, 4)).toEqual([[3, 1], [4, 1], [3, 2], [4, 2]]);
    expect(o.slice(10)).toEqual([[1, 1], [2, 1], [1, 2], [2, 2]]);
  });

  it("only appends: what the page has seen stays put, removed attempts drop out", () => {
    const rows = [row(1, 2, 1000, 1), row(2, 1, 500, 2)];
    const prev: [number, number][] = [[1, 1], [1, 2], [1, 3], [2, 1]]; // 1:3 since deleted
    expect(attemptOrder(rows, prev, 60_000)).toEqual([[1, 1], [1, 2], [2, 1]]);
    const more = [row(1, 3, 2000, 1), row(2, 2, 1900, 2)];
    expect(attemptOrder(more, [[1, 1], [1, 2], [2, 1]], 60_000)).toEqual([[1, 1], [1, 2], [2, 1], [2, 2], [1, 3]]);
  });

  it("marks where everyone has done attempt k, counting a cutoff miss as finished", () => {
    const rows = [row(1, 2, 0, 1), row(2, 1, 0, 2)];
    const order: [number, number][] = [[1, 1], [1, 2], [2, 1]];
    expect(roundMarks(rows, order, ao5)).toEqual([{ k: 1, x: 3 }]);
    const cut = formatOf("a", { numberOfAttempts: 2, attemptResult: 500 });
    const missed = [{ rid: 1, attempts: [1000, 1000, 0, 0, 0], enteredAt: 0, seed: 1 }, { rid: 2, attempts: [400, 0, 0, 0, 0], enteredAt: 0, seed: 2 }];
    expect(roundMarks(missed, [[1, 1], [2, 1], [1, 2]], cut)).toEqual([{ k: 1, x: 2 }]);
  });
});

describe("possible range (BPA / WPA)", () => {
  const ao5 = formatOf("a", null);
  it("needs 4 attempts of an average of 5", () => {
    expect(possibleRange([700, 800, 900, 0, 0], ao5)).toBeNull();
    expect(possibleRange([700, 800, 900, 1000], formatOf("m", null))).toBeNull();
  });
  it("takes the 5th as the best or as a DNF", () => {
    expect(possibleRange([700, 800, 900, 1000, 0], ao5)).toEqual({ bpa: 800, wpa: 900 });
    expect(possibleRange([700, -1, 900, 1000], ao5)).toEqual({ bpa: 867, wpa: DNF_V });
  });
  it("is the result once all 5 are in", () => {
    expect(possibleRange([700, 800, 900, 1000, 600], ao5)).toEqual({ bpa: 800, wpa: 800 });
  });
});

describe("line colours", () => {
  const m = (o: Record<number, number>) => new Map(Object.entries(o).map(([k, v]) => [Number(k), v]));
  it("keeps colours when the leader changes", () => {
    const s = colorSlots([m({ 1: 0.6, 2: 0.4 }), m({ 1: 0.2, 2: 0.8 })], 2);
    expect([s.get(1), s.get(2)]).toEqual([0, 1]);
  });
  it("gives a newcomer the slot they freed up", () => {
    const s = colorSlots([m({ 1: 0.5, 2: 0.3, 3: 0.2 }), m({ 1: 0.3, 2: 0.1, 3: 0.1, 4: 0.5 })], 3);
    expect([s.get(1), s.get(2), s.get(4), s.has(3)]).toEqual([0, 1, 2, false]);
  });
});
