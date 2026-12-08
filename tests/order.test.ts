import { describe, expect, it } from "vitest";
import { EARLY, FIX, observe, SEEN, timeline, valuesAt, type RoundLog } from "../src/oc/order";

describe("observe", () => {
  it("records new attempts as seen and changed values as fixes", () => {
    const a = observe({}, [{ rid: 1, attempts: [500], enteredAt: null }], 1000, false);
    expect(a.events).toEqual([[1, 1, 500, 1000, SEEN]]);
    const b = observe(a.last, [{ rid: 1, attempts: [700, 600], enteredAt: null }], 2000, false);
    expect(b.events).toEqual([
      [1, 1, 700, 2000, FIX],
      [1, 2, 600, 2000, SEEN],
    ]);
  });

  it("ignores a result deleted and re-entered with the same times", () => {
    const a = observe({}, [{ rid: 1, attempts: [500, 600] }], 1000, false);
    const gone = observe(a.last, [{ rid: 1, attempts: [] }], 2000, false);
    expect(gone.events).toEqual([]);
    expect(observe(gone.last, [{ rid: 1, attempts: [500, 600] }], 3000, false).events).toEqual([]);
  });

  it("marks attempts already entered well before the first look as early", () => {
    const t = Date.parse("2026-12-07T15:00:00Z");
    const o = observe({}, [{ rid: 1, attempts: [500], enteredAt: "2026-12-07T14:50:00Z" }, { rid: 2, attempts: [400], enteredAt: "2026-12-07T14:59:30Z" }], t, true);
    expect(o.events.map((e) => e[4])).toEqual([EARLY, SEEN]);
  });
});

describe("timeline", () => {
  const log = (events: RoundLog["events"]): RoundLog => ({ event: "pyram", number: 3, finished: true, events });

  it("follows the recorded order, not the fallback", () => {
    const cur = new Map([[1, [100, 200]], [2, [300]]]);
    const steps = timeline(cur, log([[2, 1, 300, 1, SEEN], [1, 1, 100, 2, SEEN], [1, 2, 200, 3, SEEN]]), [[1, 1], [1, 2], [2, 1]]);
    expect(steps.map((s) => [s.rid, s.k])).toEqual([[2, 1], [1, 1], [1, 2]]);
  });

  it("adds a correction at the end when WCA Live now differs (a late penalty)", () => {
    const cur = new Map([[1, [149, 386]], [2, [300]]]);
    const steps = timeline(cur, log([[1, 1, 149, 1, SEEN], [1, 2, 186, 2, SEEN], [2, 1, 300, 3, SEEN]]), []);
    expect(steps.at(-1)).toEqual({ rid: 1, k: 2, v: 386, from: 186 });
    expect(steps).toHaveLength(4);
    const vals = valuesAt([1, 2], steps);
    expect(vals[3]!.get(1)).toEqual([149, 186]);
    expect(vals[4]!.get(1)).toEqual([149, 386]);
  });

  it("puts attempts the watcher never saw after the recorded ones, in fallback order", () => {
    const cur = new Map([[1, [100, 200]], [2, [300]]]);
    const steps = timeline(cur, log([[1, 1, 100, 1, SEEN]]), [[2, 1], [1, 1], [1, 2]]);
    expect(steps.map((s) => [s.rid, s.k])).toEqual([[1, 1], [2, 1], [1, 2]]);
  });

  it("orders early attempts by the fallback, ahead of the recorded ones", () => {
    const cur = new Map([[1, [100, 200]], [2, [300]]]);
    const steps = timeline(cur, log([[1, 1, 100, 5, EARLY], [2, 1, 300, 5, EARLY], [1, 2, 200, 6, SEEN]]), [[2, 1], [1, 1], [1, 2]]);
    expect(steps.map((s) => [s.rid, s.k])).toEqual([[2, 1], [1, 1], [1, 2]]);
  });

  it("skips finalists who can't win and attempts since removed", () => {
    const cur = new Map([[1, [100]]]);
    const steps = timeline(cur, log([[9, 1, 50, 1, SEEN], [1, 1, 100, 2, SEEN], [1, 2, 200, 3, SEEN]]), []);
    expect(steps).toEqual([{ rid: 1, k: 1, v: 100 }]);
  });
});
