// Converts the commentators' facts workbook (the Google Sheet downloaded as
// .xlsx) into the JSON the dashboard's profile cards read. Run once before the
// competition; the facts are locked after that.
//   node pipeline/oc-notes.mjs facts.xlsx [OC2026]
// Tabs: "General" and one per event (3x3, 2x2, ...), each with WCA ID, Name and
// Fact 1-3 columns. Made by pipeline/oc-notes-sheet.mjs. Other tabs are ignored.

import { writeFileSync } from "node:fs";
import ExcelJS from "exceljs";

const [file, comp = "OC2026"] = process.argv.slice(2);
if (!file) {
  console.error("usage: node pipeline/oc-notes.mjs facts.xlsx [competition]");
  process.exit(1);
}

const EVENT_OF_SHEET = {
  "3x3": "333", "2x2": "222", "4x4": "444", "5x5": "555", "6x6": "666", "7x7": "777", "3bld": "333bf",
  oh: "333oh", clock: "clock", megaminx: "minx", pyraminx: "pyram", skewb: "skewb", "square-1": "sq1",
};
const MAX_FACTS = 3;

const text = (v) => {
  if (v === null || v === undefined) return "";
  if (typeof v === "object") {
    if ("richText" in v) return v.richText.map((r) => r.text).join("");
    if ("text" in v) return String(v.text);
    if ("result" in v) return String(v.result ?? "");
  }
  return String(v);
};

const wb = new ExcelJS.Workbook();
await wb.xlsx.readFile(file);
const out = {};
const warnings = [];
let count = 0;
for (const ws of wb.worksheets) {
  const name = ws.name.trim().toLowerCase();
  const event = name === "general" ? null : EVENT_OF_SHEET[name];
  if (name !== "general" && !event) continue;
  const head = {};
  ws.getRow(1).eachCell((c, i) => (head[text(c.value).trim().toLowerCase()] = i));
  const cId = head["wca id"], cName = head["name"];
  const cFacts = [1, 2, 3].map((i) => head[`fact ${i}`]).filter(Boolean);
  if (!cFacts.length || (!cId && !cName)) {
    warnings.push(`${ws.name}: no WCA ID/Name or Fact columns, skipped`);
    continue;
  }
  ws.eachRow((row, n) => {
    if (n === 1) return;
    const facts = cFacts.map((c) => text(row.getCell(c).value).trim()).filter(Boolean);
    if (!facts.length) return;
    const key = (cId ? text(row.getCell(cId).value).trim().toUpperCase() : "") || (cName ? text(row.getCell(cName).value).trim() : "");
    if (!key) return warnings.push(`${ws.name} row ${n}: facts but no WCA ID or name`);
    for (const f of facts) if (f.length > 120) warnings.push(`${ws.name} row ${n}: ${f.length}-character fact may wrap to 3+ lines`);
    out[key] ??= {};
    if (event) (out[key].events ??= {})[event] = facts.slice(0, MAX_FACTS);
    else out[key].general = facts.slice(0, MAX_FACTS);
    count += facts.length;
  });
}
const path = `public/oc-data/${comp}/notes.json`;
writeFileSync(path, JSON.stringify(out, null, 1));
console.log(`${count} facts for ${Object.keys(out).length} competitors -> ${path}`);
for (const w of warnings) console.warn(w);
