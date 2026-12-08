// Live odds charts: win chance through the final (lines) and right now (bars).
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { pct, shortName } from "./format";

/** Draw charts at their real pixel width so text stays the same size at any screen width. */
export function useWidth(initial: number) {
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(initial);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const set = () => el.clientWidth && setW(Math.round(el.clientWidth));
    set();
    const ro = new ResizeObserver(set);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}
const heightFor = (w: number) => (w < 420 ? 230 : 270);

export const SERIES = ["var(--s1)", "var(--s2)", "var(--s3)", "var(--s4)", "var(--s5)"];

export interface LinePoint {
  /** Attempts entered so far (0 = before the final). */
  x: number;
  win: Map<number, number>;
  /** Hypothetical (what if). */
  moving: boolean;
}

export interface LineTick {
  x: number;
  label: string;
  /** Everyone has done this attempt; unreached ticks are placeholders. */
  reached: boolean;
}

export function LineChart({
  points,
  xMax,
  ticks,
  dots,
  names,
  colorOf,
  whatIf,
}: {
  points: LinePoint[];
  xMax: number;
  ticks: LineTick[];
  /** A finalist's own attempts, drawn on their line. */
  /** `keep`: draw it even on the line's last point (a correction). */
  dots: { rid: number; x: number; title: string; keep?: boolean }[];
  names: Map<number, string>;
  colorOf: Map<number, string>;
  whatIf?: LinePoint | null;
}) {
  const [ref, W] = useWidth(560);
  // Narrow charts leave out the line-end names; the legend under the chart names the lines.
  const narrow = W < 420;
  const H = heightFor(W), L = 42, R = narrow ? 16 : 96, T = 10, B = 30;
  const x = (k: number) => L + (k / xMax) * (W - L - R);
  const at = new Map(points.map((p) => [p.x, p]));
  const y = (v: number) => T + (1 - v) * (H - T - B);
  const rids = [...names.keys()];
  // Grey lines first, coloured on top.
  rids.sort((a, b) => (colorOf.has(a) ? 1 : 0) - (colorOf.has(b) ? 1 : 0));
  const last = points[points.length - 1];
  const ends: [number, number][] = [];
  for (const rid of rids) if (colorOf.has(rid) && last) ends.push([rid, y(last.win.get(rid) ?? 0)]);
  ends.sort((a, b) => a[1] - b[1]);
  for (let i = 1; i < ends.length; i++) ends[i]![1] = Math.max(ends[i]![1], ends[i - 1]![1] + 13);
  if (ends.length) {
    ends[ends.length - 1]![1] = Math.min(ends[ends.length - 1]![1], H - B - 2);
    for (let i = ends.length - 2; i >= 0; i--) ends[i]![1] = Math.min(ends[i]![1], ends[i + 1]![1] - 13);
  }
  const lx = last ? x(Math.max(last.x, whatIf?.x ?? 0)) : x(0);
  return (
    <div ref={ref} class="chartbox">
    <svg viewBox={`0 0 ${W} ${H}`} width={W} height={H} role="img" aria-label="Win chance after each attempt entered">
      {[0, 0.25, 0.5, 0.75, 1].map((g) => (
        <g key={g}>
          <line class="ax" x1={L} x2={W - R} y1={y(g)} y2={y(g)} stroke-dasharray={g ? "2 3" : undefined} />
          <text class="axt" x={L - 6} y={y(g) + 4} text-anchor="end">
            {g * 100}%
          </text>
        </g>
      ))}
      {ticks.map((t) => (
        <g key={t.label} opacity={t.reached ? 1 : 0.45}>
          {t.x > 0 && t.x < xMax && <line class="ax" x1={x(t.x)} x2={x(t.x)} y1={y(1)} y2={y(0)} stroke-dasharray="2 3" />}
          <text class="axt" x={x(t.x)} y={H - 10} text-anchor={t.x === 0 ? "start" : "middle"}>
            {t.label}
          </text>
        </g>
      ))}
      {rids.map((rid) => {
        const col = colorOf.get(rid);
        const pts = points.map((p) => `${x(p.x).toFixed(1)},${y(p.win.get(rid) ?? 0).toFixed(1)}`).join(" ");
        return (
          <polyline
            key={rid}
            points={pts}
            fill="none"
            stroke={col ?? "var(--text-3)"}
            stroke-width={col ? 2 : 1}
            stroke-opacity={col ? 1 : 0.45}
            stroke-linejoin="round"
          >
            <title>{names.get(rid)}</title>
          </polyline>
        );
      })}
      {dots.map((d) => {
        const p = at.get(d.x);
        const col = colorOf.get(d.rid);
        if (!p || !col || (p === last && !d.keep)) return null;
        return (
          <circle key={`${d.rid}:${d.x}`} cx={x(d.x)} cy={y(p.win.get(d.rid) ?? 0)} r="3" fill={col} stroke="var(--bg)" stroke-width="1.5">
            <title>{d.title}</title>
          </circle>
        );
      })}
      {last &&
        rids
          .filter((rid) => colorOf.has(rid))
          .map((rid) => {
            const col = colorOf.get(rid)!;
            return (
              <g key={rid}>
                {whatIf && (
                  <line
                    x1={x(last.x)}
                    y1={y(last.win.get(rid) ?? 0)}
                    x2={x(whatIf.x)}
                    y2={y(whatIf.win.get(rid) ?? 0)}
                    stroke={col}
                    stroke-width="2"
                    stroke-dasharray="3 2"
                  />
                )}
                <circle cx={x(last.x)} cy={y(last.win.get(rid) ?? 0)} r="4" fill={col} stroke={col} stroke-width="2" />
              </g>
            );
          })}
      {!narrow &&
        ends.map(([rid, yy]) => (
          <text key={rid} class="lbt" x={lx + 8} y={yy + 4}>
            {shortName(names.get(rid) ?? "")}
          </text>
        ))}
    </svg>
    </div>
  );
}

export function BarChart({
  rows,
  colorOf,
  names,
  attemptsDone,
  n,
}: {
  rows: { rid: number; now: number; after?: number }[];
  colorOf: Map<number, string>;
  names: Map<number, string>;
  attemptsDone: Map<number, number>;
  n: number;
}) {
  const [ref, BW] = useWidth(380);
  // 100 only for a clinched win (exactly 1); the worker keeps anything still open below that.
  const label = (v: number) => (v >= 0.995 && v < 1 ? ">99" : String(Math.round(v * 100)));
  if (rows.length === 0)
    return (
      <div ref={ref} class="chartbox">
        <p class="hint">Nobody above 1%.</p>
      </div>
    );
  // Wide (stacked under the line chart): keep it short, the bars don't need the height.
  const BH = BW > 520 ? 210 : heightFor(BW), bl = 8, bb = 40, bt = 18;
  const slot = (BW - bl * 2) / rows.length;
  const bmax = Math.max(0.05, ...rows.map((r) => Math.max(r.now, r.after ?? 0))) * 1.12;
  const by = (v: number) => bt + (1 - v / bmax) * (BH - bt - bb);
  const hasAfter = rows.some((r) => r.after !== undefined);
  const maxChars = Math.max(4, Math.floor((slot - 4) / 7));
  const rect = (x0: number, bw: number, v: number) => {
    const h = by(0) - by(v);
    const r = Math.min(4, h, bw / 2);
    return `M${x0},${by(0)} v${-Math.max(0, h - r)} q0,${-r} ${r},${-r} h${bw - 2 * r} q${r},0 ${r},${r} v${Math.max(0, h - r)} z`;
  };
  return (
    <div ref={ref} class="chartbox">
    <svg viewBox={`0 0 ${BW} ${BH}`} width={BW} height={BH} role="img" aria-label="Win chance now">
      <line class="ax" x1="0" x2={BW} y1={by(0)} y2={by(0)} />
      {rows.map((r, i) => {
        const col = colorOf.get(r.rid) ?? "var(--text-3)";
        const cx = bl + slot * i + slot / 2;
        const bw = Math.min(BW > 520 ? 34 : 26, (hasAfter ? slot / 2 : slot) - 6);
        const last = shortName(names.get(r.rid) ?? "").split(" ").slice(1).join(" ");
        return (
          <g key={r.rid}>
            <path d={rect(hasAfter ? cx - bw - 1 : cx - bw / 2, bw, r.now)} fill={col}>
              <title>
                {names.get(r.rid)}: {pct(r.now)}
              </title>
            </path>
            <text class="vt" x={hasAfter ? cx - bw / 2 - 1 : cx} y={by(r.now) - 5} text-anchor="middle">
              {label(r.now)}
            </text>
            {r.after !== undefined && (
              <>
                <path d={rect(cx + 1, bw, r.after)} fill={col} fill-opacity=".28" stroke={col} stroke-width="1.5" stroke-dasharray="3 2">
                  <title>
                    {names.get(r.rid)} what if: {pct(r.after)}
                  </title>
                </path>
                <text class="axt" x={cx + bw / 2 + 1} y={by(r.after) - 5} text-anchor="middle">
                  {label(r.after)}
                </text>
              </>
            )}
            <text class="lbt" x={cx} y={BH - bb + 16} text-anchor="middle">
              {last.length > maxChars ? last.slice(0, maxChars - 1) + "…" : last}
            </text>
            <text class="axt" x={cx} y={BH - bb + 30} text-anchor="middle">
              {attemptsDone.get(r.rid) ?? 0}/{n}
            </text>
          </g>
        );
      })}
    </svg>
    </div>
  );
}
