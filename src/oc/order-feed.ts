// Loads the recorded attempt order for a competition: the archived
// public/oc-data/<comp>/order.json once the competition is over, otherwise
// the Worker that watches finals live (worker/). If neither answers, the page
// keeps its own estimate.

import { useEffect, useState } from "preact/hooks";
import type { OrderFeed } from "./order";

const params = new URLSearchParams(typeof location !== "undefined" ? location.search : "");
/** ?order=<url> points at another Worker (e.g. a local `wrangler dev`). */
const ORDER_API = (params.get("order") || "https://oc-order.phikid0.workers.dev").replace(/\/$/, "");

interface Entry {
  feed: OrderFeed | null;
  archived: boolean;
  at: number;
  busy: boolean;
  /** Finals already seen finished: a new one triggers a fetch. */
  done: Set<string>;
}
const feeds = new Map<string, Entry>();
const listeners = new Set<() => void>();

async function getJson(url: string): Promise<OrderFeed | null> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) return null;
    const j = (await res.json()) as OrderFeed;
    return j && typeof j.rounds === "object" ? j : null;
  } catch {
    return null; // Not there, offline, or the dev server's HTML fallback.
  }
}

/** Fetches unless it did within `minAgeMs` (or the archive was found, which never changes). */
async function load(comp: string, minAgeMs: number, finished?: string) {
  const e = feeds.get(comp) ?? { feed: null, archived: false, at: 0, busy: false, done: new Set<string>() };
  if (finished && !e.done.has(finished)) {
    if (e.at) minAgeMs = 0;
    e.done.add(finished);
  }
  if (e.archived || e.busy || Date.now() - e.at < minAgeMs) return;
  e.busy = true;
  feeds.set(comp, e);
  const archived = e.at === 0 ? await getJson(`${import.meta.env.BASE_URL}oc-data/${comp}/order.json`) : null;
  const feed = archived ?? (await getJson(`${ORDER_API}/order/${comp}`));
  feeds.set(comp, { ...e, feed: feed ?? e.feed, archived: !!archived, at: Date.now(), busy: false });
  for (const fn of listeners) fn();
}

/**
 * The recorded order for `comp`. Asks when first needed, again when a final
 * finishes (`finished` = its round id, once it is), and when the tab comes back
 * into view after a while; an open page sees new attempts from WCA Live itself.
 */
export function useOrderFeed(comp: string, finished: string | null): OrderFeed | null {
  const [, bump] = useState(0);
  useEffect(() => {
    const fn = () => bump((n) => n + 1);
    listeners.add(fn);
    const onVisible = () => !document.hidden && void load(comp, 60_000);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      listeners.delete(fn);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [comp]);
  useEffect(() => void load(comp, 30_000, finished ?? undefined), [comp, finished]);
  return feeds.get(comp)?.feed ?? null;
}
