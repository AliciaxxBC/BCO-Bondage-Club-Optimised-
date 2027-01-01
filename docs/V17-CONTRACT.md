# BCO v1.7 Contract — Helper Derived-State Cache

Design record for v1.7.0, with the v1.7.1 regression fixes recorded in section 2 and section 3.1. Current module/context rules and verified game facts live in [`INTEGRATION-CONTRACT.md`](INTEGRATION-CONTRACT.md); live numbers live only in [`../AI/CURRENT-STATE.md`](../AI/CURRENT-STATE.md), [`../benchmarks/v1.7-live-results.md`](../benchmarks/v1.7-live-results.md) and the historical [`../benchmarks/v1.6.1-live-results.md`](../benchmarks/v1.6.1-live-results.md). Earlier design records: [`V16-CONTRACT.md`](V16-CONTRACT.md), `V15`–`V11`.

## 1. Goal and constraints

Reduce repeated helper work inside R135 `InventoryAllow` validation without changing validation, permissions, prerequisites, appearance updates, `CharacterRefresh`, struggle minigame behaviour, protocol order, rate limits or addon hooks.

Constraints kept:

- R135 target, official Mod SDK v1.2.0 only, one `BCO` registration, `api.hookFunction` only.
- Production is **7 modules / 18 SDK hooks** with **8 gated skip fast paths**. New hooks: `CharacterLoadEffect` and `PoseRefresh` (priority 0, module `menu-cache`).
- Production uses `lightHooks: true`: callbacks self-isolate BCO work errors, propagate base/external errors and delegate once or take a guard-checked fast path.
- No `CharacterRefresh` hook, cache or skip. No `warmup` module, no `DialogInventoryBuild` hook, no preview warming.
- No new module, timer, listener, polling loop or protocol change. All limits stay in `src/shared/constants.js`.

## 2. Verified R135 behaviour

- `InventoryDisallow` loads the shared `CharacterLoadSimple("InventoryAllow")` helper, rebuilds its appearance with `InventoryReplaceAppearance` (existing narrow BCO helper snapshot), then calls `CharacterLoadEffect(helper)` and `PoseRefresh(helper)` for each prerequisite check. The appearance snapshot is unchanged across all assets of one group and across struggle frames that re-check the same item.
- `CharacterLoadEffect(C)` for a non-player sets `C._BlindLevel = undefined`, sets `C.Effect` from effective item `Property.Effect` then `Asset.Effect` (de-duplicated in appearance order), skips `CharacterLoadTints` (non-player early return), and sets `C.Attribute` from effective `Property.Attribute`/`Asset.Attribute` (`CheckGroup = false`).
- `PoseRefresh(C)` computes `C.AllowedActivePoseMapping` and `C.PoseMapping` from effective item `AllowActivePose`/`SetPose`, `C.ActivePose`, the previous `C.PoseMapping.BodyUpper`/`BodyLower` fallback, `PoseRecord` definitions and the `PoseFemale3DCG` category sequence (first-occurrence order). A `BodyFull` result removes upper/lower entries; truthy previous `BodyHands` deletes a legacy key from the old mapping object. Invalid pose names log through the base function.
- **v1.7.1 correction:** v1.7.0 blanket-delegated whenever current `PoseMapping.BodyHands` was truthy. Real R135 assets (`AllowActivePose` + `SetPose: ["TapedHands"]`, e.g. mittens/tape) make that true on every helper check, so the pose cache never hit for those targets and added validation overhead. v1.7.1 validates the old mapping and replays the exact legacy delete on a hit before assigning fresh output copies; if the delete throws, the base runs.

## 3. Behavioural contract

### 3.1 Scope and delegation

- Only `CharacterID === "InventoryAllow"` can hit. Every other character calls `next(args)` immediately with no compatibility query, window read or counter change.
- Each hook checks `ctx.compat.isTargetExclusive(target)` for its own target before using a snapshot. False, missing or throwing checks delegate once; base and external addon errors propagate unchanged.
- `CharacterLoadEffect` delegates when `IsPlayer` is true or throws, or when helper inputs are malformed. `PoseRefresh` delegates when `PoseRecord`/`PoseFemale3DCG` are missing or pose inputs are malformed or invalid. A truthy current `PoseMapping.BodyHands` is validated and the base legacy-key delete is replayed on hits (v1.7.1); no blanket delegation.
- Snapshots are stored only after a successful base call with clean inputs and are dropped on base error, `clear()` and `dispose()`.

### 3.2 Snapshot validation

- `CharacterLoadEffect`: helper appearance array length, every item and asset reference, effective `Property.Effect`/`Property.Attribute` inputs (property precedence and nullable-array shape). Hit assigns fresh `Effect`/`Attribute` arrays and mirrors `C._BlindLevel ??= 0; C._BlindLevel = undefined`.
- `PoseRefresh`: helper appearance item/asset references, `AllowActivePose` and `SetPose` effective array values, `ActivePose` array values/order, pose names validity (invalid input never cached), referenced `PoseRecord` entry identity/category, full `PoseFemale3DCG` length/anchors/category sequence, and previous `PoseMapping` fallback values only for categories where the stored base result depended on that fallback (uses `sameValue`, so `NaN` compares equal to `NaN`). Hit replays the exact legacy old-mapping delete and assigns fresh copied mapping objects/arrays. Validation checks appearance/active pose before catalog checks; snapshot inputs are captured after a successful base (old pose fallback values are captured before base).
- Removing or changing any validated input, pose definition, catalog entry/category, helper appearance item or base output forces a miss and fresh base call.

### 3.3 Cache manager and stats

- Provider `menu-cache.helperDerived`: category `appearance`, priority HOT/3, scope `session`, one small WeakMap record per helper; estimated bytes include the captured pose catalog; survives room leave; cleared by `clearCache()`, provider `clear`/`trimTo` and `dispose()`.
- Module stats add `helperDerived: { effect: { fastPathHits, baseCalls }, pose: { fastPathHits, baseCalls }, estimatedBytes }`; hook stats add `characterLoadEffect` and `poseRefresh`. Counters count only helper-candidate delegated calls.

## 4. Rejected choices

- **Caching for other characters or non-helper calls:** different characters have different appearance/state; non-helper hot paths must stay untouched.
- **Skipping validation or treating a snapshot hit as validation success:** `InventoryAllow`, prerequisites, `CharacterRefresh`, struggle flow and dialog rebuilds still run.
- **Partial catalog/anchor checks:** the base reads every catalog entry category; the full category sequence is validated.
- **Literal previous-mapping equality:** only fallback-dependent categories matter; dependency flags with NaN-safe comparison preserve normal hits after the base replaces `PoseMapping` while still catching fallback changes.
- **Caching invalid pose input:** the base logs `console.error` diagnostics that must not be skipped.
- **Hooking `CharacterRefresh` or caching `CharacterLoadCanvas`:** required game work; remains forbidden.
- **Formatting/caching raw output objects:** callers can mutate outputs; hits always return fresh copies.

## 5. Verification and evidence limits

- Unit: `tests/menus/helper-derived-cache.test.js` (68 tests) covers exports, delegation, hostile getters, effect/pose hits and invalidation, malformed inputs, pose validity, catalog/definition changes, `BodyHands` hit replay/deletion/fallback, dependency-false old-mapping hits (active candidates and `BodyFull`), base errors, compat gate, cache manager and lifecycle.
- Built-artifact integration: `tests/integration/v17.integration.test.js` covers 18-hook registration, session provider, repeated helper hits, unprepared non-helper calls, in-place invalidation, external addon delegation per target and error propagation.
- Focused headless R135 harness: `scripts/benchmark-live-v17.mjs` compares plain, v1.6.1 (`f75b40f`) and candidate on the other-player/helper path (headless Chrome, synthetic player and synthetic online target, not logged in). Final 3-run numbers are in [`../benchmarks/v1.7-live-results.md`](../benchmarks/v1.7-live-results.md); helper base `CharacterLoadEffect`/`PoseRefresh` calls drop to 0 on repeated unchanged checks and all synthetic struggle frames, and the scripted apply path keeps only the target `CharacterRefresh` calls.
- Chat/action regression check: `scripts/benchmark-live-v161.mjs` with `plain=none;v1.6.1=git:f75b40f;candidate=file:dist/bco.user.js` (5 headless R135 runs, rotated order, not logged in). Final numbers are in [`../benchmarks/v1.7-regression-results.md`](../benchmarks/v1.7-regression-results.md); the candidate skipped 28,714–28,844 base helper calls per run, repeated helper-dependent dialog/restraint sub-steps were faster than v1.6.1 in every run, aggregate totals were lower in the 5-run mean with mixed per-run direction, and existing chat paths matched within run-to-run variance (ranges overlap, code unchanged).
- **NOT TESTED:** live logged-in gameplay, real desktop interaction feel/hardware, real CRABS/BCX/BCTweaks installs or combinations, Violentmonkey install/update, real network/server latency, GPU timing and the real `DialogStruggleStop` minigame flow.
