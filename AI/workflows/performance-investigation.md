# Workflow — Performance Investigation

Goal: find where time actually goes during a real interaction before proposing an optimisation.

## 1. Define the workload and baseline

- Name the interaction: tying menu open, item selection, equip/apply, character refresh, menu rebuild, grid reload, sorting, queue drain, chat/input.
- Get verified reference artifacts: FAST A v1.0.0 (`git show 11d6b64:dist/bco.user.js`), FAST B v1.3.0 (`git show d3ad7eb:dist/bco.user.js`), the previous release artifact (v1.7.1 for the rebuild; use a saved/reconstructed bundle because `dist` is not committed in git) and the candidate `dist/bco.user.js`. Never compare against an unverified working tree.
- Record environment: machine, Node/Chrome version, headless or headed, logged in or not, synthetic or real player, addon set.

## 2. Trace the real call chain in R135

1. Locate the UI/game entry (`screens/Appearance.js`, `Scripts/Dialog.js`, `Inventory.js`, `Character.js`, `Drawing.js`, `ImageCache.js`, `Server.js`, etc.).
2. Follow calls through BCO hooks and back into the game. List every BCO-added operation on that path.
3. Mark what is required game work (must run) and what is BCO-added (candidate).
4. Use upstream source or `.freebuff/r135-src/`; quote line numbers in notes.

## 3. Measure before optimising

Use more than one sample and report median + spread:

- **Headless live R135 harnesses** (real R135 page, not logged in, synthetic player and synthetic online target, fresh profile per variant):
  - focused helper/menu harness `scripts/benchmark-live-v17.mjs` (`BCO_V17_*`): helper `CharacterLoadEffect`/`PoseRefresh` calls/hits, `InventoryAllow` validation path, `InventoryReplaceAppearance`, `CharacterRefresh`, digest/struggle/apply equality and cache snapshots; `BCO_V17_EXTRA=1` adds real BodyHands and cold-miss loops (`BCO_V17_EXTRA_ONLY=1` runs only those).
  - chat/action harness `scripts/benchmark-live-v161.mjs` (`BCO_V161_*`): input immediacy, wrap/render, send/queue, append/display/receive, equip/remove/restraint/refresh/build, map/sort and cache snapshots.
  - Variant syntax: `name=none`, `name=git:<ref>[:path]`, `name=file:<path>`.
- **Browser/JSDOM proxies**: `npm run benchmark:browser`, `node --expose-gc scripts/benchmark.mjs`. Historical live harnesses (`benchmark-live-v13`, `-v14`, `-v15`, `-v16`) and `benchmark-v11`/`-v12`/`-v13` scripts remain for their own versions only.
- **Diagnostics**: `BCO.getDiagnostics().modules`, `.hooks`, `.caches`, `.compat`. Production has no `warmup` module, so warm-up stats are absent. Check `menu-cache` stats `helperDerived.effect`/`.pose` (`fastPathHits`, `baseCalls`) and `estimatedBytes`, plus the `menu-cache.helperDerived` cache provider; check `net.lastDisconnectReason`/`lastDisconnectClose`, bounded `Online-*` retention (≤128), readable-queue-only expiry of queued echoes without `MsgId`, and that `DialogInventoryBuild` schedules no preview/image/idle work.

Separate:
- local queue wait vs server rate-limit window vs awaiting echo vs rendering/interaction;
- main-thread script time vs image decode/network contention vs game work;
- cache-owned estimates vs JS heap vs browser memory.

## 4. Compare with the previous release and the fast references

- Identify what changed between the fast references, last release and current version on the same path.
- Check every recent addition: hook work, selection, validation, allocations, timers, background loads, R135 `ImageCache` `MustDraw` redraws, invalidation frequency.
- Look for hidden costs behind a good headline metric (fast menu open but slower equip; validation costing more than rebuild; idle work competing with clicks; old versions' rAF input delay or pre-append pruning).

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
