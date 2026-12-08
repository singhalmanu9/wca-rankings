// Lists the competitions that have a dashboard (public/oc-data/<comp>/index.json)
// in public/oc-data/competitions.json. The order Worker reads it every few
// minutes to know which competitions to watch, so publishing a snapshot is all
// it takes to add one. Run by CI before the site build.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";

const DIR = "public/oc-data";
const list = [];
for (const comp of readdirSync(DIR, { withFileTypes: true })) {
  const file = `${DIR}/${comp.name}/index.json`;
  if (!comp.isDirectory() || !existsSync(file)) continue;
  const s = JSON.parse(readFileSync(file, "utf8"));
  list.push({ competition: s.competition, name: s.name, startDate: s.startDate, days: s.days, liveId: s.liveId ?? null });
}
list.sort((a, b) => a.startDate.localeCompare(b.startDate));
writeFileSync(`${DIR}/competitions.json`, JSON.stringify(list, null, 1) + "\n");
console.log(`competitions.json: ${list.map((c) => c.competition).join(", ")}`);
