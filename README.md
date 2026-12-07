# Apex Circuit

A 3D racing game that runs in Chrome. Built with [three.js](https://threejs.org/), with no build step.

**Play:** https://nandunr81.github.io/apex-circuit/

## Status

Step 1 of 4 (driving prototype), plus the real Nürburgring:

- **Nürburgring Nordschleife at real scale (20.7 km)**: centreline and track widths from OpenStreetMap, elevation from real terrain data (about 290 m of climb across the lap), Eifel hills and forest, armco and verges
- Apex International circuit (1,216 m), traced from the supplied track map
- Photo-scanned materials (Poly Haven, CC0), an HDR afternoon sky, about 90,000 trees generated with ez-tree and drawn as billboards
- Player car: M3 GTR (E46) in an original orange paint, no badges
- Handling that leans towards simulation: load transfer, tyre slip curves, friction circle, RWD with traction control and ABS, 6-speed gearbox (auto or manual)
- Lap timer with last and best lap, and invalid laps when you cut the track
- Chase, far chase, hood and bumper cameras
- Synthesised engine, tyre and wind sound

Still to come: a 4-car race (2 laps on Apex International, 1 lap on the Nordschleife), AI opponents, rain, menus, music.

## Controls

| Key | Action |
| --- | --- |
| ↑ / W | Throttle |
| ↓ / S | Brake (hold when stopped to reverse) |
| ← → / A D | Steer |
| Space | Handbrake |
| M | Switch between auto and manual gears |
| E / Q | Shift up / down (manual) |
| C | Change camera |
| R | Put the car back on track |
| Esc / P | Pause |

URL options: `?track=orange|nordschleife`, `?car=m3gtr|m3touring|ae86`, `?paint=ff0000`, `?autopilot=1` (test driver).

## Run locally

Any static file server works, for example:

```
python3 -m http.server 8000
```

Then open http://localhost:8000.

## Project layout

- `index.html`, `src/` — game code (ES modules)
- `src/tracks/` — track centrelines in metres
- `assets/cars/` — optimised, de-badged car models
- `lib/three/` — vendored three.js r170 (MIT)
- `tools/` — scripts used to prepare the assets (track tracing, car processing)

## Credits and licences

Car models (modified: repainted, logos, badges and liveries removed, wheels separated, optimised):

- "BMW M3 Need for speed Most Wanted" (https://skfb.ly/ouwqA) by memoov, licensed under [CC BY 4.0](http://creativecommons.org/licenses/by/4.0/).
- "2025 BMW M3 CS Touring" by OUTPISTON, licensed under [CC BY-NC-SA 4.0](http://creativecommons.org/licenses/by-nc-sa/4.0/).
- "1983 Toyota Sprinter Trueno GT-Apex (AE86)" (https://skfb.ly/pzy9u) by OUTPISTON, licensed under [CC BY-NC-SA 4.0](http://creativecommons.org/licenses/by-nc-sa/4.0/).

Because two of the models are CC BY-NC-SA, this game is non-commercial, and the modified models in `assets/cars/` are shared under the same licence.

Track and environment data:

- Nordschleife geometry: © OpenStreetMap contributors, [ODbL](https://opendatacommons.org/licenses/odbl/1-0/). `src/tracks/nordschleife.json` is a derived database under the ODbL.
- Elevation: [AWS Terrain Tiles](https://registry.opendata.aws/terrain-tiles/) (Mapzen/Tilezen; SRTM, EU-DEM and other open sources).
- Textures and HDR sky: [Poly Haven](https://polyhaven.com) (CC0): aerial_asphalt_01, forrest_ground_01, forest_ground_04, leafy_grass, sparse_grass, rocky_terrain_02, kloofendal_48d_partly_cloudy_puresky.
- Trees: generated in the browser with [ez-tree](https://github.com/dgreenheck/ez-tree) by Daniel Greenheck (MIT, see `lib/ez-tree/LICENSE`).

This is a fan project. It is not affiliated with or endorsed by BMW, Toyota, the Nürburgring, Electronic Arts or the Need for Speed series.

three.js is MIT licensed (see `lib/three/LICENSE`).
