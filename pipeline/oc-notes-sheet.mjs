// Builds the commentators' facts workbook (upload it to Google Drive as a Sheet):
// an Instructions tab with a sample card, a General tab, and one tab per event
// listing the top seeds (top 10 by PR on the psych sheet, top 16 for 3x3).
//   node pipeline/oc-notes-sheet.mjs [OC2026] [out.xlsx] [example.png]
// Read back with pipeline/oc-notes.mjs.

import { readFileSync } from "node:fs";
import ExcelJS from "exceljs";

const [comp = "OC2026", out = `.cache/${comp}-facts.xlsx`, example = ".cache/notes-card-example.png"] = process.argv.slice(2);
const dir = `public/oc-data/${comp}`;
const snap = JSON.parse(readFileSync(`${dir}/index.json`, "utf8"));

export const SHEET_NAMES = {
  "333": "3x3", "222": "2x2", "444": "4x4", "555": "5x5", "666": "6x6", "777": "7x7", "333bf": "3BLD",
  "333oh": "OH", clock: "Clock", minx: "Megaminx", pyram: "Pyraminx", skewb: "Skewb", sq1: "Square-1",
};
const TOP = (event) => (event === "333" ? 16 : 10);
const plain = (n) => n.replace(/\s*\(.*\)\s*$/, "").trim();
const fmt = (cs) => {
  if (!cs || cs <= 0) return "";
  if (cs < 6000) return (cs / 100).toFixed(2);
  const m = Math.floor(cs / 6000);
  return `${m}:${((cs - m * 6000) / 100).toFixed(2).padStart(5, "0")}`;
};

const people = new Map(snap.people.map((p) => [p.rid, p]));
const seeds = {}; // event -> [{rid, seed, pr}]
const seededIn = new Map(); // rid -> ["3x3 #2", ...]
for (const event of snap.config.events) {
  const ev = JSON.parse(readFileSync(`${dir}/${event}.json`, "utf8"));
  const single = snap.rounds[event].at(-1).format !== "a" && snap.rounds[event].at(-1).format !== "m";
  const inf = (v) => (v > 0 ? v : Infinity);
  const sorted = ev.competitors
    .filter((c) => (single ? c.prs : c.pra) > 0)
    .sort((a, b) => (single ? inf(a.prs) - inf(b.prs) || inf(a.pra) - inf(b.pra) : inf(a.pra) - inf(b.pra) || inf(a.prs) - inf(b.prs)));
  seeds[event] = sorted.slice(0, TOP(event)).map((c, i) => ({ rid: c.rid, seed: i + 1, pr: single ? c.prs : c.pra, single }));
  for (const s of seeds[event]) {
    if (!seededIn.has(s.rid)) seededIn.set(s.rid, []);
    seededIn.get(s.rid).push(`${SHEET_NAMES[event]} #${s.seed}`);
  }
}

const wb = new ExcelJS.Workbook();
const BLUE = "FFDBEAFE";
const GREY = "FFF4F4F5";
const header = (ws, cols) => {
  ws.columns = cols;
  const row = ws.getRow(1);
  row.font = { bold: true };
  row.alignment = { vertical: "middle" };
  row.height = 22;
  row.eachCell((c) => (c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: GREY } }));
  ws.views = [{ state: "frozen", ySplit: 1, xSplit: 3 }];
};
const factCols = [1, 2, 3].map((i) => ({ header: `Fact ${i}`, key: `f${i}`, width: 48 }));
const styleFacts = (ws, firstFactCol) => {
  ws.eachRow((row, n) => {
    if (n === 1) return;
    row.height = 32;
    for (let c = firstFactCol; c < firstFactCol + 3; c++) {
      const cell = row.getCell(c);
      cell.alignment = { wrapText: true, vertical: "top" };
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: BLUE } };
    }
  });
};

// ---- Instructions ----
const ins = wb.addWorksheet("Instructions");
ins.getColumn(1).width = 92;
const lines = [
  ["Facts for the Oceanic Championship commentary dashboard", { bold: true, size: 16 }],
  [""],
  ["What this is for", { bold: true, size: 12 }],
  ["During each final, the dashboard shows a profile card for a finalist (picture on the right). The facts you write here are the bullet points at the bottom of the card."],
  [""],
  ["Where to write", { bold: true, size: 12 }],
  ["• General tab: facts about the person that work for any event (who they are, their story, a fun detail)."],
  ["• Event tabs (3x3, 2x2, ...): facts about that event only (a recent result, a record, how they did at past championships)."],
  ["• Only type in the blue Fact 1, Fact 2 and Fact 3 cells. Leave the other columns, tab names and headers as they are."],
  ["• Each tab lists the top seeds by PR on the psych sheet: top 10 per event, top 16 for 3x3. Please don't add people; if someone else makes a final, that's the story."],
  [""],
  ["What shows on the card", { bold: true, size: 12 }],
  ["• At most 3 facts per card."],
  ["• For the event being shown, up to 3 of that event's facts are used. If there are fewer than 3, General facts fill the rest."],
  ["• General facts appear above event facts. Within a tab, Fact 1 comes before Fact 2. Empty cells are skipped."],
  ["• Example: 1 general fact + 2 3x3 facts gives the card on the right: the general fact first, then the two 3x3 facts."],
  [""],
  ["How much to write", { bold: true, size: 12 }],
  ["• About 90 characters per fact (one or two lines on the card). Short and punchy beats complete."],
  ["• Plain text only. Numbers like 5.71 or 1:02.34 are fine."],
  [""],
  ["When", { bold: true, size: 12 }],
  ["• Please finish by the evening of Wednesday 9 December. The facts are copied into the dashboard once before the competition and are locked once it starts."],
  ["• Several people can edit at the same time; just avoid typing in the same cell as someone else."],
];
lines.forEach(([text, font], i) => {
  const cell = ins.getCell(i + 1, 1);
  cell.value = text;
  cell.alignment = { wrapText: true, vertical: "top" };
  if (font) cell.font = font;
});
try {
  const img = wb.addImage({ buffer: readFileSync(example), extension: "png" });
  ins.getColumn(3).width = 4;
  ins.addImage(img, { tl: { col: 3, row: 1 }, ext: { width: 258, height: 570 } });
  ins.getCell("D1").value = "Example card (made-up competitor)";
  ins.getCell("D1").font = { italic: true, color: { argb: "FF52525B" } };
} catch {
  console.warn(`no example image at ${example}`);
}

// ---- General ----
const gen = wb.addWorksheet("General");
header(gen, [
  { header: "WCA ID", key: "id", width: 13 },
  { header: "Name", key: "name", width: 28 },
  { header: "Country", key: "country", width: 9 },
  { header: "Top seed in", key: "seeds", width: 30 },
  ...factCols,
]);
const everyone = [...seededIn.keys()].map((rid) => people.get(rid)).sort((a, b) => plain(a.name).localeCompare(plain(b.name)));
for (const p of everyone) gen.addRow({ id: p.id ?? "", name: plain(p.name), country: p.country, seeds: seededIn.get(p.rid).join(", ") });
styleFacts(gen, 5);

// ---- One tab per event ----
for (const event of snap.config.events) {
  const ws = wb.addWorksheet(SHEET_NAMES[event]);
  const single = seeds[event][0]?.single;
  header(ws, [
    { header: "Seed", key: "seed", width: 6 },
    { header: "WCA ID", key: "id", width: 13 },
    { header: "Name", key: "name", width: 28 },
    { header: "Country", key: "country", width: 9 },
    { header: single ? "PR single" : "PR average", key: "pr", width: 11 },
    ...factCols,
  ]);
  for (const s of seeds[event]) {
    const p = people.get(s.rid);
    ws.addRow({ seed: s.seed, id: p.id ?? "", name: plain(p.name), country: p.country, pr: fmt(s.pr) });
  }
  styleFacts(ws, 6);
}

await wb.xlsx.writeFile(out);
console.log(`${everyone.length} people in General, ${snap.config.events.length} event tabs -> ${out}`);
