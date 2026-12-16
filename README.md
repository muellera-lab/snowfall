# SnowFall

A 15-day, Dark Sky-style snow forecast: daily totals, a mix of six models, Great Lakes lake-effect analysis and snowfall maps.

Double-click `Start Snowfall.command`, or run `python3 serve.py`, then use http://localhost:8642. It needs only Python 3 and `curl`, with no accounts or API keys.

## Publishing to GitHub Pages

`.github/workflows/publish.yml` publishes the app on every push to `main` and once a day with fresh lake temperatures. In the repository, set **Settings → Pages → Source** to **GitHub Actions** before the first run. The build packs the scripts and styles into the page itself, then the workflow checks that the live page matches; if that step fails, run the workflow again. Only the page, scripts and icons are published as the site; on a public repository the source is visible too.

GitHub pauses scheduled jobs after 60 days without repository activity. If that happens, re-enable the job under **Actions → Publish**. Until then the app falls back to seasonal lake averages after two weeks.

On the phone, open the site and choose **Add to Home Screen**.

| File | Job |
|---|---|
| `serve.py` | Serves the page and refreshes `js/lake-temps.js` from NOAA twice a day |
| `js/data.js` | Open-Meteo, National Weather Service alerts, caching |
| `js/lake.js` | Lake-effect analysis and the model mix |
| `js/nws.js` | National Weather Service snowfall, used during winter alerts |
| `js/outlook.js` | Snow day chance, white holidays, model agreement |
| `js/snowpack.js` | Melting, settling and snow on the ground |
| `js/map.js` | Shaded snowfall map |
| `js/scene.js` | Snow scene at the top, drawn from the forecast |
| `js/app.js` | Interface. `HOME`, near the top, sets the place the app opens on |
| `alerts/`, `wrangler.jsonc` | Cloudflare service that checks winter alerts and the forecast, and sends notifications |
| `js/alerts.js`, `sw.js` | Signing a device up and showing notifications |
| `js/lake-mask.js` | Which grid cells are which lake |

**The mix** is a plain average of the ticked models that reach that day. Regional models stop after 2–11 days, so later days rest on fewer models.

**National Weather Service** (`js/nws.js`) snowfall comes from the local office's forecast grid, in blocks of up to 6 hours spread evenly over the hours, about a week ahead. During a winter advisory, watch or warning it replaces the mix on every day the alert touches; otherwise it is shown for comparison. Unticking it in the model table turns that off. The map always shows the models.

**Snow day chance** needs snow on the ground plus either a big overnight total or heavy snow during the 6–8 AM bus run, or else a wind chill near −20 °F. It is a rule of thumb that has not been fitted to real closings; its settings are at the top of `js/outlook.js`. **White holidays**: the box shows through November until Thanksgiving (sunset, US only) and through December until Christmas (sunset on the 24th, sunrise on the 25th). White means at least 1 inch on the ground. Within 15 days it shows this app's snow-on-the-ground estimate, with the middle 80% of ensemble runs as the likely range. Before that it shows the median of the past 30 years in ERA5-Land, which takes 30 small requests per place the first time each month.

**Lake-effect part** is snow falling in hours when the lake is at least 13 °C warmer than the air at 850 hPa, the wind has crossed at least 60 km of open water, it turns no more than 60° with height, and the place is within 160 km of the shore. Thresholds are at the top of `js/lake.js`. The None/Low/Moderate/High potential is this app's own index, not an official product.

**Snow on the ground** (`js/snowpack.js`) is simulated hourly from the mix, starting from the models' current snow depth. Dry-hour melt uses the [USDA NRCS degree-day method](https://mail.irrigationtoolbox.com/NEH/Part630_Hydrology/H_210_630_11.pdf) at its default 2.74 mm/°C-day (0.06 in/°F-day). Rainy hours use the US Army Corps of Engineers EM 1110-2-1406 rain-on-snow equation. Settling moves density toward 300 kg/m³ at 1% an hour. Sunshine, drifting and warm ground are left out.

**Version number:** the bottom of the published page shows `1.` plus the number of commits, so it goes up with every update. `serve.py --build` adds it; the copy on your own computer says "Local copy".

**Phone alerts:** a small Cloudflare Worker (`alerts/worker.js`, settings in `wrangler.jsonc`) checks Solon's winter alerts every 5 minutes, and notifies signed-up devices when one is issued, replaced, ended early, or changes its amount or times. Every hour it also works out the next 15 days' snow the way the app does (`alerts/forecast.js`), and sends one notification for each day expected to get over 6 inches; a day can trigger again only after dropping to 4 inches or less. The app shows the same days in a banner, for any place. Connect this repository to a Worker named `snowfall` in the Cloudflare dashboard and it redeploys on every push. It makes and keeps its own signing key, so there are no secrets to set. Its address goes in `ALERT_SERVICE` in `js/alerts.js`; opening that address shows the last check.

**Limits:** Open-Meteo's free service is for non-commercial use, with about 10,000 calls a day. Each new map area uses roughly 300, and results are cached for 3 hours.
