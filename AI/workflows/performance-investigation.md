# Workflow — Performance Investigation

Goal: find where time actually goes during a real interaction before proposing an optimisation.

## 1. Define the workload and baseline

- Name the interaction: tying menu open, item selection, equip/apply, character refresh, menu rebuild, grid reload, sorting, warming, queue drain.
- Get the verified previous release artifact (`git show <known-good>:dist/bco.user.js` or a saved artifact). Never compare against an unverified working tree.
- Record environment: machine, Node/Chrome version, headless or headed, logged in or not, synthetic or real player, addon set.

## 2. Trace the real call chain in R135

1. Locate the UI/game entry (`screens/Appearance.js`, `Scripts/Dialog.js`, `Inventory.js`, `Character.js`, `Drawing.js`, `ImageCache.js`, `Server.js`, etc.).
2. Follow calls through BCO hooks and back into the game. List every BCO-added operation on that path.
3. Mark what is required game work (must run) and what is BCO-added (candidate).
4. Use `read_file` on upstream source; quote line numbers in notes.

## 3. Measure before optimising

Use more than one sample and report median + spread:

- **Headless live R135 harnesses**: v1.7 focused helper harness `scripts/benchmark-live-v17.mjs` (real R135 page, not logged in, synthetic player and synthetic online target, fresh profile per variant) measures helper `CharacterLoadEffect`/`PoseRefresh` calls/hits, `InventoryAllow` validation path, `CharacterRefresh`, digest/struggle/apply equality and cache snapshots; set `BCO_V17_VARIANTS='plain=none;v1.6.1=git:f75b40f;candidate=file:dist/bco.user.js' BCO_V17_OUT=benchmarks/v1.7-live-raw.json`. The v1.6.1 chat/action harness `scripts/benchmark-live-v161.mjs` remains for chat/action work (`BCO_V161_*` env options). `scripts/benchmark-live-v15.mjs` and `benchmark-live-v16.mjs` are historical only.
- **Node synthetic harness** (`scripts/benchmark-v15.mjs`): isolates validation, sort, cache lookups, optional selection slices and scheduler cost on deterministic R135-shaped data.
- **Browser/JSDOM proxies**: `npm run benchmark:browser`, `node --expose-gc scripts/benchmark.mjs`.
- **Diagnostics**: `BCO.getDiagnostics().modules`, `.hooks`, `.caches`, `.compat`. Production has no `warmup` module since v1.5.1, so warm-up stats (`taskSlices`, `deferred*`, `selectionPending`, etc.) are absent; they only exist in the optional disabled warm-up source or historical v1.5.0 runs. In v1.7.0 check `menu-cache` stats `helperDerived.effect` / `.pose` (`fastPathHits`, `baseCalls`) and `estimatedBytes`, plus the `menu-cache.helperDerived` cache provider. Check that `DialogInventoryBuild` schedules no preview/image/idle work.

Separate:
- local queue wait vs server rate-limit window vs awaiting echo vs rendering/interaction;
- main-thread script time vs image decode/network contention vs game work;
- cache-owned estimates vs JS heap vs browser memory.

## 4. Compare with the previous release

- Identify what changed between the last good version and the current version on the same path.
- Check every recent addition (for example v1.4→v1.5 warm-up and v1.5.1 removal): hook work, selection, validation, allocations, timers, background loads, R135 `ImageCache` `MustDraw` redraws, invalidation frequency.
- Look for hidden costs behind a good headline metric (for example fast menu open but slower equip; cache validation costing more than rebuild; idle work competing with clicks).

## 5. Decide and record

Write short findings:
- measured before/after with n, median, spread, environment and evidence level;
- suspected cause with exact file/function/line references;
- whether BCO is responsible or the cost is required game work;
- proposed layer for the fix or reason not to change code.

## 6. Completion criteria

- Baseline and candidate measured under the same conditions; sample count and spread reported.
- Root cause stated in one or two sentences with references.
- Candidate fix and verification plan identified; no optimisation without a measured or source-verified bottleneck.
- Limitations stated plainly; if the result is neutral, say so. If live logged-in gameplay was not observed, write **NOT TESTED**.
