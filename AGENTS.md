# Crackle3D — agent notes

Browser 3D DIY crunchy-shell squishy. TypeScript + Vite + three.js (WebGL2) + custom XPBD. Read this before changing anything.

## Where things are

- `src/geometry` — SDF molds → tet mesh / visual surface / shell tiles / embeddings. Built in `src/workers/build.worker.ts`. **Every mold uses the same pipeline; never add per-mold deformation code.**
- `src/physics` — `softbody.ts` (XPBD, viscoelastic/plastic rest state, hold springs), `shell.ts` (stress-driven bond fracture), `fragments.ts` (rigid pieces), `tools.ts` (force-controlled finger / squeeze / pinch), `world.ts` (one toy on the table, fixed step), `events.ts` (event bus), `materials.ts` (filler + shell parameters, slider mapping).
- `src/audio` — `director.ts` (pure: events → voice plans, unit-tested), `engine.ts` (Web Audio).
- `src/render` — `stage.ts` (renderer, lights, bench, camera, adaptive resolution), `toyview.ts` (draws the world), `sss.ts`, `patterns.ts`.
- `src/game` — `loop.ts` (fixed 1/60, ≤3 steps per frame, drops the rest), `input.ts` (Pointer Events, gestures, virtual pressure), `quality.ts` (GPU-aware default quality), `recipe.ts`, `diy.ts`, `assets.ts`.
- `src/ui/ui.ts` — hash-routed screens; `src/store/saves.ts` — IndexedDB, import/export, share links.

## Rules

- Physics drives everything. No canned animation, whole-model scaling, video, random cracks or shader-only deformation. Audio, haptics and HUD only read the event bus.
- Quality levels may change render resolution, shadows, substeps and fragment caps; they must **never** turn off soft-body, shell or fragment physics.
- Fragment randomness must come from `FragmentSystem.rand()` (seeded), never `Math.random()`, so runs are reproducible.
- Tuning constants that tests calibrate against: `FINGER_FORCE.k` (3.3), `SQUEEZE_FORCE.k` (5), `SHELL_STRAIN_CALIBRATION` (3), `SHELL_SM.rings` (2), `CREEP_ONSET/RAMP`, material table. Change them only with the physics tests running, and update PHYSICS.md.
- Do not report numbers you did not measure. FPS/perf figures must name the browser, GPU renderer string (`__crackle.gl()`) and whether the window was visible.
- Assets: only CC0 / own work. New audio needs an entry in `public/audio/LICENSES.md`.
- Never deploy or publish anywhere without the owner's say-so. The owner approved the public repo github.com/vinsliu626/Crackle3D and its GitHub Pages site; every push to `main` redeploys (`.github/workflows/deploy.yml`), so push only what is ready to go live.

## Commands

```powershell
npm run dev          # 127.0.0.1:5183
npm run typecheck
npm test             # Vitest, ~1 min (physics, audio director, default quality, geometry, all 28 molds)
npm run build
npm run e2e          # Playwright on installed Chrome against `vite preview` (127.0.0.1:4183); results in e2e/results
npx playwright test e2e/perf.spec.ts --project=desktop   # perf capture only
npm run icons        # regenerate PNG icons from tools/icons.mjs
```

## Debug probe

`window.__crackle` (always present): `stats()`, `audio()`, `mode()`, `mold()`, `ready()`, `toyScreen()`, `gl()`. Read-only; tests use it to find the toy and read measured state.

## Relation to `Projects/03-Games/Crackle`

That folder is a separate C++ M5Stack round-display device version (started by Codex). This web version shares only the idea and the two CC0 recordings (copied from `Projects/05-Research/Crackle`). Do not edit the device repo from here.
