# GTFS Viewer

A browser-based viewer for [GTFS Schedule](https://gtfs.org/documentation/schedule/reference/) feeds. Everything runs client-side: files are read in your browser and nothing is uploaded.

Live: https://joelhaasnoot.github.io/gtfs-viewer/

For other timetable formats, see the sibling viewers:

- [NeTEx Viewer](https://github.com/joelhaasnoot/netex-viewer) ([live](https://joelhaasnoot.github.io/netex-viewer/))
- [KV1 Viewer](https://github.com/joelhaasnoot/kv1-viewer) ([live](https://joelhaasnoot.github.io/kv1-viewer/)), for BISON Koppelvlak 1

## Running locally

Serve the folder and open http://localhost:8420:

```bash
python3 -m http.server 8420
```

Zips you put in `input/` show up as sample buttons, read from the folder listing. The `input/` folder is not part of the repository.

`?src=<url>` loads a feed straight away, so a view can be shared or reloaded: `?src=input/feed.zip#/stops`. The server of a feed on another site has to allow it with a CORS header (`Access-Control-Allow-Origin`); without it, download the feed and drop it on the page.

## Supported input

Drop a `.zip`, a folder, or the loose `.txt` files. The files may be in a subfolder or a nested zip. One feed is shown at a time.

- **Timetables**: `agency`, `routes`, `trips`, `stop_times`, `shapes` and `frequencies`.
  - Trips of a route in the same direction with the same stops are grouped into a *pattern*. GTFS has no such record; the numbers are the viewer's own, busiest first.
  - A trip in `frequencies.txt` is written out per departure in timetables, departures and counts.
  - Empty times are interpolated, by `shape_dist_traveled` where the feed has it and otherwise evenly per stop. They are shown in italics, as are times with `timepoint` 0.
  - Times past midnight (25:10) are kept as they are and belong to the service day they started on.
- **Calendar**: `calendar` with the exceptions in `calendar_dates`, or either one alone.
- **Stops**: `stops` with stations, entrances and boarding areas, and `transfers`.
- **Colours**: a route without `route_color` gets the colour of its mode.
- **Any other file**, such as fares or pathways, can be read as a table on the Files page.

Not supported: GTFS Realtime, and on-demand service (GTFS-Flex) beyond marking those stop times.

## Large feeds

`stop_times.txt` of a national feed is larger than the longest string a JavaScript engine allows, so no file is held as text:

- **Decompression.** The zip's central directory is read with `Blob.slice`, and each file is inflated as a stream with `DecompressionStream('deflate-raw')`.
- **Parsing.** A byte-level CSV scanner (`js/csv.js`) walks the stream chunk by chunk. Ids are looked up as bytes and only decoded when they are shown.
- **Storage.** Trips, stop times and shape points go into typed arrays.
- **Raw records.** The Files page streams the file again and stops when it has enough matches.

| Feed | Zip | CSV | Stop times | Read in Node | Typed arrays |
|---|---|---|---|---|---|
| Netherlands (OVapi) | 296 MB | 1.8 GB | 22.2 million | 15 s | ~0.9 GB |
| De Lijn | 201 MB | 2.3 GB | 11.9 million | 12 s | ~0.5 GB |
| FlixBus Europe | 60 MB | 349 MB | 237,000 | 3 s | ~0.15 GB |
| SNCF TER | 2.6 MB | 28 MB | 240,000 | 0.3 s | — |

Measured on an M-series Mac. In Chrome the Dutch feed takes 12 s, or about twice that in a background tab.

## Views

- **Overview**: period, counts, files, agencies, routes by mode.
- **Routes** → **route**: stop patterns, services, a map, and a timetable of the selected pattern on the selected date or for one service.
- **Trip**: stop times, days, the other trips of its block, transfers, and a map.
- **Stops** → **stop**: details, stops of the same station, transfers, and departures on the selected date. A station shows the departures of all its stops.
- **Calendar**: trips per service day; click a day to select it.
- **Service**: the days of a `service_id` and the routes that use it.
- **Map**: all stops and the busiest pattern of each route, by mode or agency.
- **Files**: raw records with search. Ids link to their page, and column headers carry a short description.
- **Checks**: missing files and columns, references to records that do not exist, impossible times, services that never run, unused records. This is not a full validation; use the [Canonical GTFS Validator](https://gtfs-validator.mobilitydata.org/) for that.

## Code

- `js/schema.js`: files, fields, route types and other enumerations.
- `js/csv.js`: zip input, streaming CSV scanner, raw record search.
- `js/model.js`: typed tables, calendar, patterns, departures, checks.
- `js/app.js`: hash router and views.

## Libraries

- [Leaflet](https://leafletjs.com/) 1.9.4, from cdnjs.
- [MapLibre GL JS](https://maplibre.org/) 5.9.0 and maplibre-gl-leaflet 0.1.3, from jsDelivr.

Map tiles are from [OpenFreeMap](https://openfreemap.org/), with an OpenStreetMap raster fallback.

## License

MIT, see [LICENSE](LICENSE).
