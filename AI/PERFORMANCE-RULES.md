# BCO Performance Rules

These rules turn the project mission into build-time checks. Use [`../src/shared/constants.js`](../src/shared/constants.js) for every numeric limit; never hard-code a second copy.

## 1. Interaction path first

- The player must feel no added latency while equipping, applying, sorting or opening menus.
- Item-application path (R135): `InventoryAllow` → `InventoryAllow` helper checks (`InventoryReplaceAppearance`, `CharacterLoadEffect`, `PoseRefresh` in `InventoryDisallow`) → `CharacterAppearanceSetItem` → `CharacterRefresh` → `DialogInventoryBuild` → preview/menu rebuild. BCO must not add synchronous or competing background work during this sequence; the v1.7.0 helper derived-state cache may skip base `CharacterLoadEffect`/`PoseRefresh` only for the shared helper after full snapshot validation.
- **Production has no preview warm-up since v1.5.1.** `warmup`/`images`/`warmup-scheduler` are optional, disabled sources and are not imported by `src/entry/userscript.js`. Background preview loads through the game `ImageCache` can mark characters `MustDraw = true`, forcing extra redraws during play. Do not re-enable preview warming in production without live evidence that interaction latency improves and a design that avoids that redraw churn.
- Forbidden synchronously inside a game hook: preview URL construction, hidden-item checks, inventory scans, queue builds, dynamic-image calls, image requests, allocations proportional to full inventory, cache signature construction over whole inventories on every call unless measured cheap and bounded.
- Acceptable in an observational hook: `next(args)`, a cheap context check, small bounded validation, O(1) cache bookkeeping.

## 2. Warm-up budget and scheduling (optional disabled experiment only)

These rules apply only if the optional `warmup` module and `src/shared/warmup-scheduler.js` are ever re-enabled. They are not part of the shipped v1.5.1 production path.

- A warm-up task targets **2–4 ms** of main-thread work. `WARMUP_TASK_BUDGET_MS` is the hard slice target; `WARMUP_IDLE_MIN_REMAINING_MS` is the minimum remaining idle time before starting.
- A slice must measure its real duration with the injected clock. If slices regularly exceed the budget, reduce selection batch size (adaptive 8 → 1) or the work per slice. Stats expose `taskSlices`, `maxTaskMs`, `avgTaskMs`, `budgetExceeded`.
- Pause or defer when:
  - the user interacted within `WARMUP_INTERACTION_QUIET_MS` (passive capture listeners for pointerdown, keydown, wheel, touchstart);
  - `ScreenIsLoading` is true or the document is hidden (one bounded retry, `IMAGE_WARM_BUSY_RETRY_MS`);
  - the browser offers no genuine idle time (`requestIdleCallback` fired only on timeout, or remaining idle time is below the minimum).
- Timeout-only callbacks (`requestIdleCallback` with `didTimeout === true`) are not idle: clear the callback, count `deferredNoIdle`, and arm no retry timer. A non-timeout deadline below `WARMUP_IDLE_MIN_REMAINING_MS` behaves the same way (clear callback, no retry). Input events do not re-arm warm-up; only a fresh `schedule()` call (a new warm-up request) arms again. Never use `setTimeout(0)` as a work-slice fallback; if `requestIdleCallback` is missing or throws, report unavailability and run no work.
- Only one pending idle callback or retry timer per scheduler. No permanent timer, interval, polling loop or continuous rAF loop.
- Cancel stale work on new context/inventory, screen change, focus-group change, room leave, disposal. Remove all listeners and timers on disposal. Never schedule duplicate work for the same URL.

## 3. Cache quality gates

A cache is allowed only when it is expensive to compute, frequently reused, cheap to hit, bounded and correct on invalidation.

- Prefer game-owned caches; never duplicate game data or image caches.
- Cache hits must not construct large composite keys, clone whole structures (except where the game's contract requires fresh copies), scan the cache, or validate data that cannot change silently.
- Validation must be at least as cheap as the work it saves; if not, narrow or remove the cache. v1.5 reduced `InventoryReplaceAppearance` validation to one pass without weakening any check; v1.5.1 compares appearance-map cache inputs directly (including `assetTable.length`) without building a signature string.
- Invalidate on: inventory changes, appearance changes, asset table replacement/mutation, addon asset changes, module/screen change, chat space change, room leave for room-scoped data, dispose, game version change. When unsure, call the base function.
- Helper derived-state snapshots (`CharacterLoadEffect`/`PoseRefresh`, v1.7.0) are allowed only for `CharacterID === 'InventoryAllow'`. Validate every base input, including pose catalog category order, `PoseRecord` definitions, effective item properties and dependency-aware previous `PoseMapping` fallback values (NaN-safe). Never cache invalid pose input, return fresh outputs, propagate base errors and drop the snapshot on error/clear/dispose. Non-helper calls must not read compat or window state.
- Keep room-specific (appearance maps, image warm state) separate from session data (text caches).
- Share only immutable inputs/snapshots; never hand out cached arrays/Maps directly where the game may mutate them.
- Bound every structure with `BCO_LIMITS`. Evict low-priority speculative entries first.
- The 300 MiB cache budget is **soft headroom and an upper guardrail**. Never allocate dummy data. Shipped caches stay far below it.
- Report BCO cache estimates separately from JS heap and browser memory. `width * height * 4` is an estimate, never measured RAM.

## 4. Image warming rules (optional disabled experiment only)

- Do not run preview warming in production (see section 1). The remaining rules apply only to the optional disabled source.
- Use only the game's own loader (`win.DrawGetImage` preferred, then `win.DrawImageCache.get`).
- Never create `Image` objects, never call `.decode()`, never force GPU uploads, never delete/clear/unload game entries.
- Select only previews the game is likely to draw next: preview URLs for the first 27 `DialogInventory` items on `Character/Appearance`, skipping hidden and malformed items. Prefer metadata work before image work.
- Start at most one URL per warming slice. Wait for completion via the entry's `loaded()` Promise when available; use one bounded timeout (`IMAGE_WARM_AWAIT_TIMEOUT_MS`). On timeout mark `timedOut`, keep the URL tracked, never re-request it. Use the retry timer only when no Promise exists.
- Bounds: `IMAGE_WARM_MAX_PENDING` queued, `IMAGE_WARM_MAX_ENTRIES` tracked, `IMAGE_WARM_MAX_ESTIMATED_BYTES` estimated decoded bytes, `IMAGE_WARM_MAX_PER_BUILD` per build.

## 5. Addon and hook rules

- Fast paths that skip `next(args)` (eight gated hooks in v1.7.0: `fragmentText`, `GetWrapTextSize`, `ServerSendQueueProcess`, `AssetGetAllAppearanceForCharacter`, `DialogInventorySort`, `InventoryReplaceAppearance`, `CharacterLoadEffect`, `PoseRefresh`) must first verify `ctx.compat.isTargetExclusive(target)` and delegate otherwise. This check must be cheap and lazy (throttled metadata read), never a per-interaction scan. Each target is gated separately.
- Never defer `ChatRoomChatInputChangeHandler`: R135 runs it synchronously per input event and v1.6.1 registers no hook for it. A reduced call count is not worth a delayed visible update.
- Preserve `this`, arguments, return values and base errors. Call `next(args)` exactly once unless a documented gated fast path skips it.
- Production uses the light hook adapter (`lightHooks: true`): each callback must stay synchronous, isolate its own BCO work errors, and let base/external errors propagate. Do not add a production callback that depends on the central defensive wrapper for error isolation.
- No new hooks without source evidence and ownership coordination. One owner per target in `src/core/hooks.js`.
- No `patchFunction`, no direct game function replacement, no SDK duplication.

## 6. Networking rules

- Read-only observation. Never modify queues, rate-limit timestamps, ordering or payloads. No retries, resends or extra requests.
- A queue skip is allowed only when the queue is readable and empty, and only when the compat gate allows it.
- Do not add timers or alternative pumps to wake a queue; the game already pumps every frame and after every send.

## 7. Measurement and acceptance

- Measure realistic workloads with enough samples: report n, median, spread, environment and evidence level.
- Never tune only a synthetic benchmark while making the real interaction worse. Always compare against the verified previous release artifact.
- Run the smallest relevant check first, then `npm run check` before release: build, full Vitest, distribution verification.
- Use the current harnesses for performance work:
  - `BCO_V17_VARIANTS='plain=none;v1.6.1=git:f75b40f;candidate=file:dist/bco.user.js' BCO_V17_SAMPLES=12 BCO_V17_FRAMES=120 BCO_V17_OUT=benchmarks/v1.7-live-raw.json node scripts/benchmark-live-v17.mjs` (headless Chrome on real R135, not logged in, synthetic player and synthetic online target: focused other-player/helper validation and restriction-apply path around cached helper `CharacterLoadEffect`/`PoseRefresh`; plain + v1.6.1 + candidate with fresh profiles). Excludes network/server latency; final 3-run v1.7 results are in [`../benchmarks/v1.7-live-results.md`](../benchmarks/v1.7-live-results.md);
  - `BCO_V161_VARIANTS='plain=none;v1.6.0=git:633fee1;candidate=file:dist/bco.user.js' BCO_V161_CHAT_SAMPLES=24 BCO_V161_WRAP_ROUNDS=8 BCO_V161_ACTION_SAMPLES=12 BCO_V161_GAP_MS=250 BCO_V161_OUT=benchmarks/v1.6.1-live-raw.json node scripts/benchmark-live-v161.mjs` (historical v1.6.1 chat/action harness: event-to-visible input timing, wrap/render/receive/send/queue overhead, equip/remove/restraint/refresh/build, cache/memory snapshots; plain + v1.6.0 + candidate with fresh profiles). Add `BCO_V161_ADDON=1` for simulated Mod SDK external hooks on fast-path targets. Excludes network/server latency;
  - `BCO_V16_VARIANTS='plain=none;v1.2=git:cf895db;v1.5.1=git:ab4b1a3;candidate=file:dist/bco.user.js' BCO_V16_CHAT_SAMPLES=24 BCO_V16_WRAP_ROUNDS=8 BCO_V16_ACTION_SAMPLES=12 BCO_V16_GAP_MS=250 BCO_V16_OUT=benchmarks/v1.6-live-raw.json node scripts/benchmark-live-v16.mjs` (historical v1.6.0 comparison);
  - `node scripts/benchmark-v15.mjs` (Node synthetic: helper validation, sort, caches, selection slices, scheduler slices); historical v1.5.1 live script/report remain for their own version;
  - `npm run benchmark:browser` and `node --expose-gc scripts/benchmark.mjs` for the existing browser/JSDOM proxies.
- For chat changes, verify input updates are visible synchronously (no rAF deferral), the rendered log stays within the batch window, message order/content/scroll/replies are preserved and the headless append/display/receive medians approach plain R135. For action changes, separate required base `CharacterRefresh`/canvas time from BCO-updated sort/map/helper work; the headless probe counts one base `CharacterRefresh` per ordinary action and BCO adds none.
- State clearly: synthetic, JSDOM, headless live R135 with synthetic player, live logged-in gameplay, real addons. If not observed, write **NOT TESTED**.
- Do not claim a percentage without measurement. Neutral results are valid results.
