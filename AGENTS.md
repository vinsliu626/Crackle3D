# Crackle3D — agent notes

Browser 3D DIY crunchy-shell squishy. TypeScript + Vite + three.js (WebGL2) + custom XPBD. Read this before changing anything.

## Where things are

- `src/geometry` — SDF molds → tet mesh / visual surface / shell tiles / embeddings. Built in `src/workers/build.worker.ts`. **Every mold uses the same pipeline; never add per-mold deformation code.**
- `src/physics` — `softbody.ts` (XPBD, viscoelastic/plastic rest state, hold springs), `shell.ts` (stress-driven bond fracture), `fragments.ts` (rigid pieces), `structure.ts` (materials per tet, sacs), `fluid.ts` (sac pressure, burst, spilled particles), `tools.ts` (force-controlled finger / squeeze / pinch), `world.ts` (one toy on the table, fixed step), `events.ts` (event bus), `materials.ts` (filler + shell parameters, slider mapping), `core.ts` (owns World + tools, runs in `src/workers/physics.worker.ts`), `protocol.ts` (messages, packed snapshot layout), `toystate.ts` (what rendering reads), `raycast.ts`.
- `src/audio` — `director.ts` (pure: events → voice plans, unit-tested), `grains.ts` (pure DSP: modelled fracture, tear and wet grains, unit-tested; no oscillators or sweeps, they made the first version sound like whistles), `engine.ts` (Web Audio).
- `src/render` — `stage.ts` (renderer, lights, bench, camera, adaptive resolution), `toyview.ts` (draws the world), `fluidview.ts` + `fluidsurface.ts` (sacs and spilled filling), `sss.ts`, `patterns.ts`.
- `src/game` — `physics.ts` (`PhysicsClient` talks to the core; `ToyMirror` is the main-thread copy of the toy that view, audio, HUD and picking read), `loop.ts` (fixed 1/60, ≤3 steps per frame, drops the rest; one batch in flight to the core), `input.ts` (Pointer Events, gestures, virtual pressure), `quality.ts` (GPU-aware default quality), `recipe.ts`, `diy.ts`, `assets.ts`.
- `src/ui/ui.ts` — hash-routed screens; `moldpanel.ts` / `corepanel.ts` / `fillpanel.ts` — DIY step panels; `pictures.ts` — option cards with pictures (sheets in `src/assets/pictures`, made by `tools/pictures.ts`); `src/game/choices.ts` — faces, patterns, decorations, coverage, one-tap fillings; `src/store/saves.ts` — IndexedDB, import/export, share links.

## Rules

- Physics drives everything. No canned animation, whole-model scaling, video, random cracks or shader-only deformation. Audio, haptics and HUD only read the event bus.
- Quality levels may change render resolution, shadows, substeps and fragment caps; they must **never** turn off soft-body, shell or fragment physics.
- Fragment randomness must come from `FragmentSystem.rand()` (seeded), never `Math.random()`, so runs are reproducible.
- Physics runs in the worker. Main-thread code must not import or step `World`; it reads `ToyMirror` and sends commands through `PhysicsClient`. New per-frame state for the view goes into the snapshot (`protocol.ts` layout + `core.ts` snapshot + `ToyMirror`), and `tests/core.test.ts` must keep passing (core + mirror identical to a directly driven World). `?physics=main` runs the same core inline.
- Tuning constants that tests calibrate against: `FINGER_FORCE.k` (3.3), `SQUEEZE_FORCE.k` (5), `SHELL_STRAIN_CALIBRATION` (3), `SHELL_SM.rings` (2), `CREEP_ONSET/RAMP`, `FLUID`, `SKIN_MU/TENSILE`, material table. Change them only with the physics tests running, and update PHYSICS.md.
- Do not report numbers you did not measure. FPS/perf figures must name the browser, GPU renderer string (`__crackle.gl()`) and whether the window was visible.
- Assets: only CC0 / own work. New audio needs an entry in `public/audio/LICENSES.md`.
- Never deploy or publish anywhere without the owner's say-so. The owner approved the public repo github.com/vinsliu626/Crackle3D and its GitHub Pages site; every push to `main` redeploys (`.github/workflows/deploy.yml`), so push only what is ready to go live.

## Commands

```powershell
npm run dev          # 127.0.0.1:5183
npm run typecheck
npm test             # Vitest, ~1 min (physics, fluid, audio director and grains, option pictures, default quality, geometry, all 33 molds, DIY 2.0). Files run in parallel: split a file that takes over ~50 s (molds-1..4 share moldcheck.ts)
npm run build
npm run e2e          # Playwright on installed Chrome against `vite preview` (127.0.0.1:4183); results in e2e/results
npx playwright test e2e/perf.spec.ts --project=desktop   # perf capture only; run it alone, nothing else on the machine
# Functional e2e files may run side by side against one `npm run preview` if each gets its own --output=e2e/.out/<name>
npm run pictures     # remake the DIY option pictures (~1.5 min; needs Chrome). Run it after adding an option or changing how one looks; tests/pictures.test.ts fails if an option has no picture. `npm run pictures -- shell filling` remakes only those groups
npm run icons        # regenerate PNG icons from tools/icons.mjs
```

## Debug probe

`window.__crackle` (always present): `stats()` (includes `physics: 'worker' | 'main'`, `physMs` core time per step, `mainMs` main-thread time per frame), `audio()`, `mode()`, `mold()` (the toy on screen), `ready()` (the current toy is built and on screen, and no rebuild is queued), `toyScreen()`, `gl()`. `stats()` also has `particles` (spilled) and `sacs` (load, fill, burst per sac). Read-only; tests use it to find the toy and read measured state.

A new toy's view is shown only once its shaders have compiled in the background (`Stage.precompile`); the old view stays on screen until then and is disposed one frame after the swap, so the shader programs both share are not deleted and rebuilt. Don't dispose a view before its replacement has been drawn.

## Relation to `Projects/03-Games/Crackle`

That folder is a separate C++ M5Stack round-display device version (started by Codex). This web version shares only the idea and the two CC0 recordings (copied from `Projects/05-Research/Crackle`). Do not edit the device repo from here.
