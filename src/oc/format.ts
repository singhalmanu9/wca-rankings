// Times, names and percentages for the championship dashboard.
// Results are WCA attempt results: centiseconds, -1 DNF, -2 DNS, 0 none.

export const DNF = -1;
export const DNS = -2;

/** A result for display: 5.71, 1:02.34, DNF. Infinity counts as DNF. */
export function fmtTime(v: number | null | undefined): string {
  if (v === null || v === undefined || v === 0) return "";
  if (v === DNF || v === Infinity) return "DNF";
  if (v === DNS) return "DNS";
  if (v < 0) return "";
  const cs = Math.round(v);
  if (cs < 6000) return (cs / 100).toFixed(2);
  const min = Math.floor(cs / 6000);
  const rest = cs - min * 6000;
  return `${min}:${(rest / 100).toFixed(2).padStart(5, "0")}`;
}

/**
 * Parses a typed time the way WCA Live does: digits fill from the right
 * (571 → 5.71, 10234 → 1:02.34); "5.71" and "1:02.34" work too; d, / or dnf is
 * a DNF. Returns centiseconds, DNF (-1), or null when it can't be read.
 */
export function parseTime(input: string): number | null {
  const s = input.trim().toLowerCase();
  if (!s) return null;
  if (s === "d" || s === "/" || s === "dnf") return DNF;
  if (/^\d+$/.test(s)) {
    if (s.length > 7) return null;
    const n = s.padStart(6, "0");
    const cs = Number(n.slice(-2));
    const sec = Number(n.slice(-4, -2));
    const min = Number(n.slice(0, -4));
    const total = min * 6000 + sec * 100 + cs;
    return total > 0 ? total : null;
  }
  const m = /^(?:(\d+):)?(\d{1,2}|\d+)(?:\.(\d{1,2}))?$/.exec(s);
  if (!m) return null;
  const min = m[1] ? Number(m[1]) : 0;
  const sec = Number(m[2]);
  if (m[1] && sec >= 60) return null;
  const cs = m[3] ? Number(m[3].padEnd(2, "0")) : 0;
  const total = min * 6000 + sec * 100 + cs;
  return total > 0 ? total : null;
}

/** "Liam Smith (李)" → "Liam Smith": localized names in brackets are dropped. */
export const plainName = (name: string) => name.replace(/\s*\(.*\)\s*$/, "").trim();

/** "Liam James Smith" → "L. James Smith" (first initial, rest as written). */
export function shortName(name: string): string {
  const parts = plainName(name).split(/\s+/);
  if (parts.length < 2) return parts[0] ?? "";
  return `${parts[0]![0]}. ${parts.slice(1).join(" ")}`;
}

export function initials(name: string): string {
  const parts = plainName(name).split(/\s+/);
  return ((parts[0]?.[0] ?? "") + (parts.length > 1 ? parts[parts.length - 1]![0] : "")).toUpperCase();
}

/** Win chance for display: 0%, <0.1%, 4.2%, 37%, >99%, 100%. */
export function pct(x: number | undefined): string {
  if (x === undefined || Number.isNaN(x)) return "—";
  if (x <= 0) return "0%";
  if (x >= 1) return "100%";
  if (x >= 0.995) return ">99%";
  if (x < 0.001) return "<0.1%";
  return (x * 100).toFixed(x < 0.1 ? 1 : 0) + "%";
}

export const ordinal = (n: number) => {
  const s = n % 100 >= 11 && n % 100 <= 13 ? "th" : ["th", "st", "nd", "rd"][n % 10] ?? "th";
  return `${n}${s}`;
};

export const EVENT_NAMES: Record<string, string> = {
  "333": "3x3",
  "222": "2x2",
  "444": "4x4",
  "555": "5x5",
  "666": "6x6",
  "777": "7x7",
  "333bf": "3BLD",
  "333fm": "FMC",
  "333oh": "OH",
  clock: "Clock",
  minx: "Megaminx",
  pyram: "Pyraminx",
  skewb: "Skewb",
  sq1: "Square-1",
  "444bf": "4BLD",
  "555bf": "5BLD",
  "333mbf": "MBLD",
};

/** "Final", "Round 2"... from a round number and the event's round count. */
export const roundName = (n: number, of: number) => (n === of ? "Final" : of === 4 && n === 3 ? "Semi-final" : `Round ${n}`);

/** Local clock time (viewer's time zone). */
export const clock = (iso: string | Date) =>
  new Date(iso).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });

/** MBLD attempt result (format 0DDTTTTTMM) for display: "9/10 52:31". */
export function fmtMbld(v: number): string {
  if (v === DNF) return "DNF";
  if (v <= 0) return "";
  const s = String(v).padStart(10, "0");
  const dd = Number(s.slice(1, 3));
  const ttttt = Number(s.slice(3, 8));
  const mm = Number(s.slice(8, 10));
  const solved = 99 - dd + mm;
  const attempted = solved + mm;
  const t = ttttt === 99999 ? "?" : `${Math.floor(ttttt / 60)}:${String(ttttt % 60).padStart(2, "0")}`;
  return `${solved}/${attempted} ${t}`;
}

export const fmtResult = (event: string, v: number | null | undefined) =>
  event === "333mbf" && v ? fmtMbld(v) : fmtTime(v);
