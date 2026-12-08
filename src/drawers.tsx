// Slide-in panels: the column picker (from the right; a bottom sheet on
// phones) and the page menu (from the left).

import { useEffect, useRef } from "preact/hooks";
import type { Meta } from "./data";

export function Drawer({
  side,
  title,
  onClose,
  children,
}: {
  side: "left" | "right";
  title: string;
  onClose: () => void;
  children: preact.ComponentChildren;
}) {
  const close = useRef<HTMLButtonElement>(null);
  const latest = useRef(onClose);
  latest.current = onClose;
  useEffect(() => {
    close.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && latest.current();
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
  return (
    <div class="drawer-layer">
      <div class="scrim" onClick={onClose} />
      <aside class={`drawer ${side}`} role="dialog" aria-modal="true" aria-label={title}>
        <div class="drawer-head">
          <h2>{title}</h2>
          <button type="button" class="drawer-close" ref={close} aria-label="Close" onClick={onClose}>
            ✕
          </button>
        </div>
        <div class="drawer-body">{children}</div>
      </aside>
    </div>
  );
}

// ---- Columns ----------------------------------------------------------------

const COLUMNS_KEY = "wca-rankings:columns";
/** Shown on every view whatever is picked. */
export const ALWAYS_COLUMNS = ["prSingle", "prAverage"];
export const DEFAULT_COLUMNS = ["peakMo5r", "decayed", "last10", "sustained", "sustainedTrimmed"];

/** The picked columns, kept in this browser only. */
export function loadColumns(): string[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(COLUMNS_KEY) ?? "null");
    if (Array.isArray(v)) return v.filter((x): x is string => typeof x === "string");
  } catch {
    // Unreadable or blocked storage: fall back to the defaults.
  }
  return DEFAULT_COLUMNS;
}

export function saveColumns(keys: string[]) {
  try {
    localStorage.setItem(COLUMNS_KEY, JSON.stringify(keys));
  } catch {
    // Private mode or storage disabled: the choice just lasts this visit.
  }
}

/** Category heading, with the Worlds year spelled out. */
export function categoryLabel(meta: Meta, key: string, label: string): string {
  return key === "worlds" ? `${label} ${meta.lastWorlds.date.slice(0, 4)}` : label;
}

export function ColumnDrawer({
  meta,
  eventMetrics,
  eventName,
  sorted,
  picked,
  setPicked,
  onClose,
}: {
  meta: Meta;
  eventMetrics: string[];
  eventName: string;
  sorted: string;
  picked: string[];
  setPicked: (keys: string[]) => void;
  onClose: () => void;
}) {
  const optional = meta.metrics.filter((m) => !ALWAYS_COLUMNS.includes(m.key)).map((m) => m.key);
  const inCategory = (c: string) => meta.metrics.filter((m) => m.category === c).map((m) => m.key);
  const presets: [string, string[]][] = [
    ["Default", DEFAULT_COLUMNS],
    [categoryLabel(meta, "worlds", "Since Worlds"), inCategory("worlds")],
    ["Recent peaks", inCategory("peaks")],
    ["Form", inCategory("form")],
    ["All", optional],
  ];
  const on = new Set(picked);
  const same = (keys: string[]) => keys.length === on.size && keys.every((k) => on.has(k));
  const toggle = (key: string) => setPicked(on.has(key) ? picked.filter((k) => k !== key) : [...picked, key]);

  return (
    <Drawer side="right" title="Columns" onClose={onClose}>
      <p class="drawer-hint">Pick the stats to show as columns. Your choice is saved in this browser.</p>
      <h3>Presets</h3>
      <div class="presets">
        {presets.map(([name, keys]) => (
          <button key={name} type="button" class={same(keys) ? "chip active" : "chip"} onClick={() => setPicked(keys)}>
            {name}
          </button>
        ))}
      </div>
      {meta.categories.map((c) => {
        const metrics = meta.metrics.filter((m) => m.category === c.key);
        if (metrics.length === 0) return null;
        return (
          <section key={c.key}>
            <h3>{categoryLabel(meta, c.key, c.label)}</h3>
            {metrics.map((m) => {
              const always = ALWAYS_COLUMNS.includes(m.key);
              const applies = eventMetrics.includes(m.key);
              return (
                <label key={m.key} class={applies ? "pick" : "pick na"}>
                  <input
                    type="checkbox"
                    checked={always || on.has(m.key)}
                    disabled={always}
                    onChange={() => toggle(m.key)}
                  />
                  <span class="pick-text">
                    <span class="pick-name">
                      {m.label}
                      {always && <span class="pill">always</span>}
                      {m.key === sorted && <span class="pill sorting">sorting</span>}
                      {!applies && <span class="pill">not for {eventName}</span>}
                    </span>
                    {m.blurb && <span class="pick-blurb">{m.blurb}</span>}
                  </span>
                </label>
              );
            })}
          </section>
        );
      })}
    </Drawer>
  );
}

// ---- Pages ------------------------------------------------------------------

export const PAGES = [
  { key: "rankings", label: "Rankings", ready: true },
  { key: "graphs", label: "Graphs", ready: false },
  { key: "stats", label: "Stat explanations", ready: false },
  { key: "oceanic", label: "Oceanic Championship 2026", ready: true },
  // The live test run of the championship dashboard, kept up for feedback.
  { key: "spain", label: "Spanish Championship 2026", ready: true },
  { key: "gods", label: "Era of the Two Gods", ready: false },
  { key: "pressure", label: "Diamonds Under Pressure", ready: false },
  { key: "ai", label: "AI usage", ready: true },
] as const;
export type PageKey = (typeof PAGES)[number]["key"];

export function PageMenu({ page, setPage, onClose }: { page: PageKey; setPage: (p: PageKey) => void; onClose: () => void }) {
  return (
    <Drawer side="left" title="Pages" onClose={onClose}>
      <nav class="pages">
        {PAGES.map((p) => (
          <button
            key={p.key}
            type="button"
            class={p.key === page ? "page-link current" : "page-link"}
            disabled={!p.ready}
            aria-current={p.key === page ? "page" : undefined}
            onClick={() => {
              setPage(p.key);
              onClose();
            }}
          >
            {p.label}
            {!p.ready && <span class="pill">coming soon</span>}
          </button>
        ))}
      </nav>
    </Drawer>
  );
}

export function MenuIcon() {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
      <path d="M4 7h16M4 12h16M4 17h16" stroke="currentColor" stroke-width="2" stroke-linecap="round" fill="none" />
    </svg>
  );
}

export function ColumnsIcon() {
  return (
    <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true">
      <path d="M4 5h16v14H4zM9.5 5v14M14.5 5v14" stroke="currentColor" stroke-width="1.8" fill="none" stroke-linejoin="round" />
    </svg>
  );
}
