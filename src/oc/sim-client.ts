// Queues simulation jobs on a Web Worker, caches results by input, and keeps
// timings so the page can switch to manual mode on slow devices.

import type { Format, ModelInput, SimResult } from "./model";
import type { SimJob } from "./sim.worker";

let worker: Worker | null = null;
let nextId = 1;
const pending = new Map<number, (r: SimResult) => void>();
const cache = new Map<string, SimResult>();
/** Recent job timings (ms), newest last. */
export const timings: number[] = [];

function getWorker(): Worker {
  if (!worker) {
    worker = new Worker(new URL("./sim.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (e: MessageEvent<{ id: number; result: SimResult }>) => {
      const done = pending.get(e.data.id);
      pending.delete(e.data.id);
      timings.push(e.data.result.ms);
      if (timings.length > 50) timings.shift();
      done?.(e.data.result);
    };
  }
  return worker;
}

export function cacheKey(inputs: ModelInput[], fmt: Format, sims: number, seed: number): string {
  // Solves rarely change; their count and last values identify them well enough with the rest.
  return JSON.stringify([
    fmt,
    sims,
    seed,
    inputs.map((c) => [c.rid, c.eligible ? 1 : 0, c.solves.length, c.solves[c.solves.length - 1] ?? 0, c.ages[c.ages.length - 1] ?? 0, c.fixed, c.pr ?? 0]),
  ]);
}

export function cached(inputs: ModelInput[], fmt: Format, sims: number, seed: number): SimResult | undefined {
  return cache.get(cacheKey(inputs, fmt, sims, seed));
}

export function runSim(inputs: ModelInput[], fmt: Format, sims: number, seed: number): Promise<SimResult> {
  const key = cacheKey(inputs, fmt, sims, seed);
  const hit = cache.get(key);
  if (hit) return Promise.resolve(hit);
  const id = nextId++;
  const job: SimJob = { id, inputs, fmt, sims, seed };
  return new Promise((resolve) => {
    pending.set(id, (r) => {
      cache.set(key, r);
      if (cache.size > 400) cache.delete(cache.keys().next().value!);
      resolve(r);
    });
    getWorker().postMessage(job);
  });
}

/** Stable seed per event and chart point, so results don't jitter between updates. */
export function seedOf(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h >>> 0;
}
