# BCO Performance Rules

These rules turn the project mission into build-time checks. Use [`../src/shared/constants.js`](../src/shared/constants.js) for every numeric limit; never hard-code a second copy.

## 1. Interaction path first

- The player must feel no added latency while equipping, applying, sorting or opening menus.
- Item-application path (R135): `InventoryAllow` → `InventoryAllow` helper checks (`InventoryReplaceAppearance`, `CharacterLoadEffect`, `PoseRefresh` in `InventoryDisallow`) → `CharacterAppearanceSetItem` → `CharacterRefresh` → `DialogInventoryBuild` → preview/menu rebuild. BCO must not add synchronous or competing background work during this sequence; the v1.7.0 helper derived-state cache (BodyHands fixed in v1.7.1) may skip base `CharacterLoadEffect`/`PoseRefresh` only for the shared helper after full snapshot validation.
- **There is no preview warm-up.** Preview warming was removed from production in v1.5.1 and its unused source/tests/limits were deleted in v1.8.0. Background preview loads through the game `ImageCache` can mark characters `MustDraw = true`, forcing extra redraws during play. Do not add preview warming, image-warming caches or preview requests to hooks.
- Forbidden synchronously inside a game hook: preview URL construction, hidden-item checks, inventory scans, queue builds, dynamic-image calls, image requests, allocations proportional to full inventory, cache signature construction over whole inventories on every call unless measured cheap and bounded.
- Acceptable in an observational hook: `next(args)`, a cheap context check, small bounded validation, O(1) cache bookkeeping.

## 2. Cache quality gates

A cache is allowed only when it is expensive to compute, frequently reused, cheap to hit, bounded and correct on invalidation.

- Prefer game-owned caches; never duplicate game data or image caches.
- Cache hits must not construct large composite keys, clone whole structures (except where the game's contract requires fresh copies), scan the cache, or validate data that cannot change silently.
- Validation must be at least as cheap as the work it saves; if not, narrow or remove the cache. v1.5 reduced `InventoryReplaceAppearance` validation to one pass without weakening any check; v1.5.1 compares appearance-map cache inputs directly (including `assetTable.length`) without building a signature string.
- Invalidate on: inventory changes, appearance changes, asset table replacement/mutation, addon asset changes, module/screen change, chat space change, room leave for room-scoped data, dispose, game version change. When unsure, call the base function.
- Helper derived-state snapshots (`CharacterLoadEffect`/`PoseRefresh`, since v1.7.0) are allowed only for `CharacterID === 'InventoryAllow'`. Validate every base input, including pose catalog category order, `PoseRecord` definitions, effective item properties and dependency-aware previous `PoseMapping` fallback values (NaN-safe). Replay the R135 legacy old-mapping delete when `BodyHands` is truthy on hits (v1.7.1); fall back to base if delete/assignment throws. Read snapshot inputs after a successful base (old pose fallback values before base). Never cache invalid pose input, return fresh outputs, propagate base errors and drop the snapshot on error/clear/dispose. Non-helper calls must not read compat or window state.
- Keep room-specific data (appearance maps) separate from session data (text caches, helper snapshots).
- Share only immutable inputs/snapshots; never hand out cached arrays/Maps directly where the game may mutate them. The frozen empty array used for empty helper effect inputs in v1.8.0 is internal only, never returned to callers.
- Cache-manager accounting (`report`/`sync`) is called only when size or estimated bytes change (v1.8.0 text caches); a replacing set on an existing key does not churn the manager.
- Bound every structure with `BCO_LIMITS`.
- The 300 MiB cache budget is **soft headroom and an upper guardrail**. Never allocate dummy data. Shipped caches stay far below it. Category budgets since v1.8.0 are 120 MiB menu, 120 MiB appearance and 60 MiB text; the removed image/warm-up categories freed 145 MiB of nominal headroom.
- Report BCO cache estimates separately from JS heap and browser memory. Estimates are not measured RAM.

## 3. Addon and hook rules

- Fast paths that skip `next(args)` (eight gated hooks since v1.7.0: `fragmentText`, `GetWrapTextSize`, `ServerSendQueueProcess`, `AssetGetAllAppearanceForCharacter`, `DialogInventorySort`, `InventoryReplaceAppearance`, `CharacterLoadEffect`, `PoseRefresh`) must first verify `ctx.compat.isTargetExclusive(target)` and delegate otherwise. This check must be cheap and lazy (throttled metadata read, inline clock read since v1.8.0), never a per-interaction scan. Each target is gated separately.
- Never defer `ChatRoomChatInputChangeHandler`: R135 runs it synchronously per input event and v1.6.1 registers no hook for it. A reduced call count is not worth a delayed visible update.
- Preserve `this`, arguments, return values and base errors. Call `next(args)` exactly once unless a documented gated fast path skips it.
- Production uses the light hook adapter (`lightHooks: true`): each callback must stay synchronous, isolate its own BCO work errors, and let base/external errors propagate. Do not add a production callback that depends on the central defensive wrapper for error isolation.
- No new hooks without source evidence and ownership coordination. One owner per target in `src/core/hooks.js`.
- No `patchFunction`, no direct game function replacement, no SDK duplication.

## 4. Networking rules

- Read-only observation. Never modify queues, rate-limit timestamps, ordering or payloads. No retries, resends or extra requests.
- A queue skip is allowed only when the queue is readable and empty, and only when the compat gate allows it. Queue readers prefer the game's lexical `ServerSendRateLimitQueue` and fall back to a window property only when no lexical array exists (v1.7.1); the runtime hook reads the cached lexical queue before calling the reader (v1.8.0).
- Do not add timers or alternative pumps to wake a queue; the game already pumps every frame and after every send.
- Echo expiry for queued entries without `MsgId` is allowed only when the send queue is readable and no longer holds that exact payload; keep them when the queue is unreadable. Nested `ServerDisconnect` calls delegate only and must not double-count or warn twice. Since v1.8.0 only `ChatRoomChat` sends reach the echo tracker, the eviction event text is built once per tracker, and a pending-count note is skipped when the count did not change.
- Diagnostics hot paths (`src/core/diagnostics.js`) use single-lookup counter updates and a budget-before-membership note check (v1.8.0); keep the same bounded key/event limits and output.

## 5. Measurement and acceptance

- Measure realistic workloads with enough samples: report n, median, spread, environment and evidence level.
- Never tune only a synthetic benchmark while making the real interaction worse. Always compare against the verified previous release artifact.
- Run the smallest relevant check first, then `npm run check` before release: build, full Vitest, distribution verification.
- Use the current harnesses for performance work:
  - `scripts/benchmark-live-v17.mjs` (headless Chrome on real R135, not logged in, synthetic player and synthetic online target: focused other-player/helper validation and restriction-apply path around cached helper `CharacterLoadEffect`/`PoseRefresh`; `BCO_V17_EXTRA=1` adds the real BodyHands asset pair and cold-miss loops, `BCO_V17_EXTRA_ONLY=1` runs only those). Final v1.8 results: [`../benchmarks/v1.8-live-results.md`](../benchmarks/v1.8-live-results.md); historical v1.7.1 results: [`../benchmarks/v1.7.1-live-results.md`](../benchmarks/v1.7.1-live-results.md).
  - `scripts/benchmark-live-v161.mjs` (chat/action harness: event-to-visible input timing, wrap/render/receive/send/queue overhead, equip/remove/restraint/refresh/build, cache/memory snapshots; plain + baseline variants + candidate with fresh profiles; `BCO_V161_ADDON=1` adds simulated Mod SDK external hooks on fast-path targets). Final v1.8 results: [`../benchmarks/v1.8-regression-results.md`](../benchmarks/v1.8-regression-results.md).
  - `npm run benchmark:browser` and `node --expose-gc scripts/benchmark.mjs` for the existing browser/JSDOM proxies.
- For chat changes, verify input updates are visible synchronously (no rAF deferral), the rendered log stays within the batch window, message order/content/scroll/replies are preserved and the headless append/display/receive medians approach plain R135. For action changes, separate required base `CharacterRefresh`/canvas time from BCO-updated sort/map/helper work; the headless probe counts one base `CharacterRefresh` per ordinary action and BCO adds none.
- State clearly: synthetic, JSDOM, headless live R135 with synthetic player, live logged-in gameplay, real addons. If not observed, write **NOT TESTED**.
- Do not claim a percentage without measurement. Neutral results are valid results.
