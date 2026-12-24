# Crackle3D — agent notes

Browser 3D DIY crunchy-shell squishy. TypeScript + Vite + three.js (WebGL2) + custom XPBD. Read this before changing anything.

## Where things are

- `src/geometry` — SDF molds → tet mesh / visual surface / shell tiles / embeddings. Built in `src/workers/build.worker.ts`. **Every mold uses the same pipeline; never add per-mold deformation code.**
- `src/physics` — `softbody.ts` (XPBD, viscoelastic/plastic rest state, hold springs), `shell.ts` (stress-driven bond fracture), `fragments.ts` (rigid pieces), `structure.ts` (materials per tet, sacs), `fluid.ts` (sac pressure, burst, spilled particles), `tools.ts` (force-controlled finger / squeeze / pinch), `hand.ts` (the other hand tools: knife, needle, peel, scrape, roller, plate, tweezers…), `cut.ts` (splits the tet mesh along a blade), `decor.ts` (glued-on solids that wear loose and fall), `moldtool.ts` (two mold halves pulled off), `freeze.ts` (whole solver state written out and laid back over a fresh toy), `world.ts` (one toy on the table, fixed step), `events.ts` (event bus), `materials.ts` (filler + shell parameters, slider mapping), `core.ts` (owns World + tools, runs in `src/workers/physics.worker.ts`), `protocol.ts` (messages, packed snapshot layout), `toystate.ts` (what rendering reads), `raycast.ts`.
- `src/craft` — workbench stations: `bowl.ts` (2D fluid with materials and dye), `pour.ts` (level table), `stations.ts` (injector, piping bag, knife, lamp…). They are **not** part of `World`: they only change the recipe, and the toy is rebuilt from it.
- `src/audio` — `director.ts` (pure: events → voice plans, unit-tested), `grains.ts` (pure DSP: modelled fracture, tear and wet grains, unit-tested; no oscillators or sweeps, they made the first version sound like whistles), `engine.ts` (Web Audio).
- `src/render` — `stage.ts` (renderer, lights, bench, camera, adaptive resolution), `toyview.ts` (draws the world), `shellview.ts` (one per layer), `fluidview.ts` + `fluidsurface.ts` (sacs and spilled filling), `decorview.ts`, `paint.ts` (3D paint textures in made-shape space), `section.ts` (CPU cross-section), `bench.ts` + `props.ts` (stations and tools in hand), `sss.ts`, `patterns.ts`.
- `src/game` — `physics.ts` (`PhysicsClient` talks to the core; `ToyMirror` is the main-thread copy of the toy that view, audio, HUD and picking read), `loop.ts` (fixed 1/60, ≤3 steps per frame, drops the rest; one batch in flight to the core), `input.ts` (Pointer Events, gestures, virtual pressure), `quality.ts` (GPU-aware default quality), `recipe.ts` (the one recipe format, `sanitizeRecipe` for everything that comes from outside), `demos.ts` (15 demo recipes and the dice), `brushes.ts`, `pigment.ts` (paint-like mixing), `diy.ts`, `assets.ts`.
- `src/ui/ui.ts` — hash-routed screens; `moldpanel.ts` / `corepanel.ts` / `mixpanel.ts` / `fillpanel.ts` / `shellpanel.ts` / `paintpanel.ts` / `adornpanel.ts` / `structpanel.ts` — DIY step panels; `benchui.ts` + `rack.ts` — tool rack and stations; `gallery.ts` — demo and collection cards; `pictures.ts` — option cards with pictures (sheets in `src/assets/pictures`, made by `tools/pictures.ts`); `src/game/choices.ts` — faces, patterns, decorations, coverage, one-tap fillings; `src/store/saves.ts` — IndexedDB, import/export, share links.

## Rules

- Physics drives everything. No canned animation, whole-model scaling, video, random cracks or shader-only deformation. Audio, haptics and HUD only read the event bus.
- Quality levels may change render resolution, shadows, substeps and fragment caps; they must **never** turn off soft-body, shell or fragment physics.
- Fragment randomness must come from `FragmentSystem.rand()` (seeded), never `Math.random()`, so runs are reproducible.
- Physics runs in the worker. Main-thread code must not import or step `World`; it reads `ToyMirror` and sends commands through `PhysicsClient`. New per-frame state for the view goes into the snapshot (`protocol.ts` layout + `core.ts` snapshot + `ToyMirror`), and `tests/core.test.ts` must keep passing (core + mirror identical to a directly driven World). `?physics=main` runs the same core inline.
- Tuning constants that tests calibrate against: `FINGER_FORCE.k` (3.3), `SQUEEZE_FORCE.k` (5), `SHELL_STRAIN_CALIBRATION` (3), `SHELL_SM.rings` (2), `CREEP_ONSET/RAMP`, `FLUID`, `SKIN_MU/TENSILE`, material table. Change them only with the physics tests running, and update PHYSICS.md.
- Do not report numbers you did not measure. FPS/perf figures must name the browser, GPU renderer string (`__crackle.gl()`) and whether the window was visible.
- A saved half-broken toy (`freeze.ts`) is tied to the solver's fields: when you add state to `World` or anything it owns, run `tests/freeze.test.ts`; when old states can no longer be laid over a new toy, raise the version there. Such states stay in IndexedDB, never in exports or links.
- Demo recipes are plain recipes. Change one, then run `tests/demos-*.test.ts` (each must break, burst or peel the way its card says) and `npm run pictures -- demo`.
- Assets: only CC0 / own work. New audio needs an entry in `public/audio/LICENSES.md`.
- Never deploy or publish anywhere without the owner's say-so. The owner approved the public repo github.com/vinsliu626/Crackle3D and its GitHub Pages site; every push to `main` redeploys (`.github/workflows/deploy.yml`), so push only what is ready to go live.

## Commands

```powershell
npm run dev          # 127.0.0.1:5183
npm run typecheck
npm test             # Vitest, 27 files; as two halves side by side (npx vitest run --shard=1/2 and 2/2) ~2.5 min on an idle laptop. Files run in parallel: split a file that takes over ~50 s (molds-1..4 share moldcheck.ts)
npm run build
npm run e2e          # Playwright on installed Chrome against `vite preview` (127.0.0.1:4183); results in e2e/results
npx playwright test e2e/perf.spec.ts --project=desktop   # perf capture only (~9 min); run it alone. Every run stores the machine's CPU load and is repeated when other programs were busy; PERF_ONLY="high@1x/worker,filled:high" measures only those again
npx playwright test e2e/perf-demos.spec.ts --project=desktop   # the 15 demos and the 14 tools; alone too
npx playwright test e2e/soak.spec.ts --project=desktop         # 42 toys, memory must come back (~4 min)
npx playwright test e2e/film.spec.ts --project=desktop         # records e2e/results/film.webm (picture + the game's own sound; not in git)
npx playwright test e2e/mobile.spec.ts --project=mobile        # touch; includes a whole toy made by one finger
# A press whose result a test checks is timed with toyTime() / hold() (e2e/helpers.ts), never waitForTimeout(): on a busy machine the toy runs in slow motion and a press timed by the clock is a shorter one
# Functional e2e files may run side by side against one `npm run preview` if each gets its own --output=e2e/.out/<name>
npm run pictures     # remake the DIY option pictures (~3 min; needs Chrome). Run it after adding an option or changing how one looks; tests/pictures.test.ts fails if an option has no picture. `npm run pictures -- shell filling` remakes only those groups
npm run icons        # regenerate PNG icons from tools/icons.mjs
```

## Debug probe

`window.__crackle` (always present): `stats()` (includes `physics: 'worker' | 'main'`, `physMs` core time per step, `mainMs` main-thread time per frame), `audio()`, `mode()`, `mold()` (the toy on screen), `ready()` (the current toy is built and on screen, and no rebuild is queued), `toyScreen()`, `gl()`. `stats()` also has `particles` (spilled), `sacs` (load, fill, burst per sac), `layers`, `decor`, `steps` (physics steps since the page opened: the toy's own clock) and `gpu` (geometries, textures, shader programs held). `bench()` reads the station in use, `recipe()` the toy's recipe, `size()` its made width, height, depth and volume. In dev builds `window.__app` is the running `App`. Read-only; tests use it to find the toy and read measured state.

A new toy's view is shown only once its shaders have compiled in the background (`Stage.precompile`); the old view stays on screen until then and is disposed one frame after the swap, so the shader programs both share are not deleted and rebuilt. Don't dispose a view before its replacement has been drawn.

## Relation to `Projects/03-Games/Crackle`

That folder is a separate C++ M5Stack round-display device version (started by Codex). This web version shares only the idea and the two CC0 recordings (copied from `Projects/05-Research/Crackle`). Do not edit the device repo from here.
