// Freezes the Worker's recorded attempt order into public/oc-data/<comp>/order.json
// once a competition is over (a day after its last day), so its pages no
// longer depend on the Worker. Prints the archived competitions; CI commits them.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";

const DIR = "public/oc-data";
const API = (process.env.ORDER_API || "https://oc-order.phikid0.workers.dev").replace(/\/$/, "");
const DAY = 86_400_000;
const done = [];
for (const comp of readdirSync(DIR, { withFileTypes: true })) {
  const dir = `${DIR}/${comp.name}`;
  if (!comp.isDirectory() || !existsSync(`${dir}/index.json`) || existsSync(`${dir}/order.json`)) continue;
  const s = JSON.parse(readFileSync(`${dir}/index.json`, "utf8"));
  const end = Date.parse(`${s.startDate}T00:00:00Z`) + (s.days + 1) * DAY;
  if (Date.now() < end) continue;
  try {
    const res = await fetch(`${API}/order/${s.competition}`, { signal: AbortSignal.timeout(20_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const feed = await res.json();
    const n = Object.values(feed.rounds ?? {}).reduce((t, r) => t + r.events.length, 0);
    if (n === 0) {
      console.error(`${s.competition}: nothing recorded, skipped`);
      continue;
    }
    writeFileSync(`${dir}/order.json`, JSON.stringify(feed));
    done.push(s.competition);
    console.error(`${s.competition}: archived ${n} events`);
  } catch (e) {
    console.error(`${s.competition}: ${e.message}`);
  }
}
console.log(done.join(" "));
