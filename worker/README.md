# Attempt-order Worker

WCA Live only keeps when each result was last saved, so a page opened after a final can't tell the order the attempts came in. This Cloudflare Worker watches finals live and records that order for the championship dashboard.

- **Which competitions:** every minute, a cron trigger reads `oc-data/competitions.json` from the site. CI generates that file from the published snapshots. Any competition that is on, give or take a day and a half, gets its watcher woken. Publishing a snapshot is all it takes to add a competition.
- **Watching:** there is one Durable Object per competition. It polls open finals every 5 s while one is being entered, and otherwise once a minute. It keeps watching a finished final for 6 hours to catch late penalties, then stops until the next cron wake-up.
- **Reading:** `GET /order/<comp>` returns the recorded events, and `GET /health` shows the last poll, the next poll and the last error. Nothing can be written from outside.
- **Archiving:** a day after a competition ends, the nightly site build freezes the order into `public/oc-data/<comp>/order.json` (see `pipeline/oc-archive.mjs`). The page prefers that file to the Worker.

The recording logic, `observe`, lives in `src/oc/order.ts` and is shared with the page and the tests.

## Deploying

`.github/workflows/worker.yml` deploys on any push to `worker/` or `src/oc/order.ts`. It uses the repository secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`.

## Testing locally

Point the Worker at the WCA Live replay server:

```
node test/live/replay.mjs SpanishChampionship2026 --from 2026-12-07T14:27:00Z --speed 5
cd worker && npx wrangler dev --test-scheduled --var LIVE_API:http://localhost:5199/api --var TEST_COMP:SpanishChampionship2026
curl "http://127.0.0.1:8787/__scheduled?cron=*+*+*+*+*"
curl http://127.0.0.1:8787/order/SpanishChampionship2026
```

Then open the dashboard with `&order=http://127.0.0.1:8787` to have it read from the local Worker.
