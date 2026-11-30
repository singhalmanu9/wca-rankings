# Recency Weighted Rankings

Rankings for every official WCA event that weigh recent results more than old
ones, instead of only all-time PR single and average. Filter by world,
continent or country, sort by any ranking system, and pick which ones show as
columns (the choice is saved in your browser; PR single and average always show).

Live at https://singhalmanu9.github.io/wca-rankings/

## Ranking systems

Grouped as in the Columns drawer:

| Column | What it measures |
|---|---|
| Peak single / average since Worlds | Bests at competitions starting on or after the latest World Championship |
| Peak Mo5R since Worlds | Best mean of 5 consecutive round results since the latest World Championship; a DNF round makes the window DNF |
| 1/3/6/12-month peak single / average | Bests at competitions that started in the last 30, 91, 182 or 365 days |
| XP weighted mean | Exponentially weighted mean of every successful round result, weight halving every 3 months; needs 3 rounds and one in the last year |
| Sustained average | Last 100 attempts (50 for 6x6, 7x7, FMC, 4BLD, 5BLD, MBLD): plain mean of the successful solves, nothing trimmed; DNFs are left out and shown as a count (accuracy for FMC and blindfolded). DNS never counts |
| Trimmed sustained average | The same attempts, averaged WCA-style: best and worst 5% dropped, DNFs count as worst, too many DNFs makes it a DNF. Not offered for FMC and blindfolded |
| Last 10 rounds | Mean of the last 10 round results; DNF rounds and missed cutoffs use a slot but aren't averaged, and then the count is shown |
| 2026 improvement | How much the PR dropped since January 1, as a percentage of the PR going into the year (PR average; PR single for blindfolded). Multi-Blind shows points gained on the PR single instead of a percentage. Only the current world top 200 by that PR are ranked. The year follows the export date |
| PR single / average | All-time bests, as on the official rankings (for reference). Hover any PR-style value for the competition and how long ago it was |

"Round result" is the round average, except for blindfolded events, where it's
the round's best single. Best-of rounds of other events are skipped. The
rolling columns only rank people with a result in the event in the last 2 years.

The ± column shows how each competitor's rank in the selected column changed
over the last 10 days (▲ up, ▼ down, NEW if they didn't qualify then). The build
computes every ranking a second time as of 10 days before the export, using only
competitions that started by then; 10 rather than 7 so a weekend competition
still counts while its results take a few days to be posted. Hover the arrow
for the comparison date and the earlier value.

While registration for the next World Championship is open, the region menu
also has a "Worlds 2027 field": the top 100 among competitors registered for
that event (from the WCA API, refreshed with each nightly run, and rebuilt
whenever the list changes). The defending podium from the previous Worlds gets
a crown there. The
competition is set in [pipeline/fetch-field.mjs](pipeline/fetch-field.mjs); the
field stays up through Worlds and for a week after, for reference during it.
"Since Worlds" switches to a new Worlds only once its results are posted.

All parameters live at the top of [pipeline/metrics.ts](pipeline/metrics.ts).
To add a ranking system, add an entry to `METRICS` there; the build and the site
pick it up automatically.

## How it works

Everything is precomputed; the page never calculates rankings itself, it just
loads small JSON files (`public/data/<event>/<region>.json`, the top 100 per
region for every metric).

GitHub Pages only serves static files, so the nightly job runs in GitHub
Actions ([deploy.yml](.github/workflows/deploy.yml)), free for public repos:

1. **Check** (twice a day, 03:15 and 15:15 UTC): compare the WCA export's
   `export_date` with the live site's `meta.json`, and stop if nothing is new.
   The WCA publishes a new export nightly around 00:30 UTC.
2. **Build**: download the [WCA results export](https://www.worldcubeassociation.org/export/results)
   (TSV, format v2), run `pipeline/build.ts`, build the site.
3. **Deploy** to Pages. The page shows "Results as of ..." above the table and
   warns if that's more than 3 days old.

Pushes to `main` always rebuild. GitHub switches off scheduled workflows in
public repos after 60 days without activity, so when the last commit is more
than 50 days old the check job pushes an empty "[skip ci]" commit (about 7 a
year, only while the repo is otherwise idle). A failed run emails the repo
owner, and the page shows a stale-data warning after 3 days.

## Local development

```sh
npm install
# Download and unzip the export into .cache/tsv (~390 MB zip)
curl -L -o .cache/export.zip https://www.worldcubeassociation.org/export/results/v2/tsv
unzip -o .cache/export.zip -d .cache/tsv -x WCA_export_scrambles.tsv
npm run data   # ~20 s, writes public/data
npm run dev
npm test
```

This information is based on competition results owned and maintained by the
World Cube Association, published at https://worldcubeassociation.org/results.

This site is owned and maintained by Abhimanyu Singhal (2013SING12). It is not
affiliated with or maintained by the WCA in any way.
