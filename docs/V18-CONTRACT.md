# BCO v1.8.0 Design Record — Clean Rebuild

v1.8.0 keeps the proven v1.7.1 runtime behaviour and removes the abandoned preview-warm-up experiment and other dead weight, with small measured hot-path reductions. It is not a new capability release: gameplay, appearance, chat order, protocol, rate limits and addon hooks are unchanged.

## Starting point and reference versions

- **FAST A:** v1.0.0, git `11d6b64e4168d59fc6001c429d194426c0c3c9cb` (`BCO - Copy`, 4 modules). Its useful ideas (bounded chat window/archive, read-only networking observation, room-leave memo cleanup) already exist in a safer form in v1.7.1. Its old `ChatRoomSendChat` history trim broke R135 auto-punish items and stays removed.
- **FAST B:** v1.3.0, git `d3ad7ebe216a82278cb0be7c4f6177875a095b37` (`BCO - Copy (2)`, 8 modules). Its fast menu paths (appearance-map cache, reused collator, helper `InventoryAllow` snapshot) and idle text preload are all in v1.7.1; the disabled warm-up pieces that sat beside them were the only dead weight.
- **Baseline:** v1.7.1 working tree (built for the comparison as the reconstructed v1.7.1 bundle). Its helper derived-state cache, BodyHands replay, lexical queue preference, disconnect guard, bounded `Online-*` retention and queued-echo expiry are kept.

## What changed in v1.8.0

### Removed (dead experiment and stale tooling)

- Deleted `src/optimisations/warmup/`, `src/optimisations/images/`, `src/shared/warmup-scheduler.js`, `tests/warmup/`, `tests/images/`.
- Deleted `scripts/benchmark-v14.mjs`, `scripts/benchmark-v15.mjs`, `scripts/benchmark-v14-report.mjs`.
- Removed `DialogInventoryBuild` from `HOOK_POLICIES`; production still has **7 modules / 18 SDK hooks** and **8 gated skip fast paths**.
- Removed image/warm-up constants from `src/shared/constants.js` and the `images`/`warmup` categories from `src/shared/cache-manager.js`.
- Rebalanced the remaining soft category budgets to **menu 120 MiB, appearance 120 MiB, text 60 MiB** (300 MiB total). These remain upper guardrails, never allocation targets.
- Updated `tests/cache/cache-manager.test.js`, `tests/memory/v14-cache-lifecycle.test.js`, `tests/integration/v14.integration.test.js` and `tests/integration/v15.integration.test.js` for three cache categories, no warm-up module and the current version constant. The suite has **38 test files**.

### Hot-path trims (no behaviour change)

| File | Change |
| --- | --- |
| `src/core/diagnostics.js` | Counter update does one `Map.get` (common `+1` skips the finite check); `note` checks the key budget before membership below the limit. |
| `src/optimisations/networking/echo-monitor.js` | Eviction event text is built once per tracker; the `net.chat.pending` note is skipped when the pending count did not change (send at cap + shift keeps count constant). |
| `src/optimisations/networking/send-monitor.js` | The echo tracker is called only when `args[0] === 'ChatRoomChat'`. |
| `src/shared/addon-compat.js` | `ensureCurrent()` reads the injected clock inline; `refresh()` still uses `readClock`. Same throw/NaN handling. |
| `src/optimisations/menus/helper-derived-cache.js` | Empty effect arrays in helper miss inputs reuse the frozen internal `EMPTY_ARRAY` instead of allocating a slice. Hits still return fresh outputs. |
| `src/optimisations/rendering/text-wrap.js` | Both controllers call `managed.sync()` only when cache size or estimated bytes changed. |
| `src/optimisations/runtime/server-queue.js` | The hook reads the cached lexical `lexicalQueue` before falling back to `readQueue()`. |

### Kept from v1.7.1 / v1.7.0 / v1.6.1 / v1.3 / v1.0

- Post-append batched chat retention (active 50–74, exact 50 at batch boundaries, 300-record ring archive, protected collapsed sections, indicator-scoped reply capture, vanilla synchronous chat input).
- Narrow gated helper derived-state cache for `CharacterLoadEffect`/`PoseRefresh` only for `InventoryAllow`, with full snapshot validation, fresh outputs, error invalidation and legacy `BodyHands` delete replay on hits; `CharacterRefresh` remains unhooked.
- Gated `InventoryReplaceAppearance` helper snapshot, 16-entry appearance-map cache, reused collator sort and 11-file idle menu text prefetch.
- Observation-only networking: send/connection counters, bounded 32-entry echo tracker with lazy TTL, reentrant disconnect guard with bounded reason/close notes, lexical queue preference, bounded `Online-*` retention (128), room-leave memo cleanup.
- Light production hook adapter, read-only SDK metadata compatibility gate (2 s lazy refresh), no protocol/traffic changes, no timers or polling.

## Verification and limits

- `npm run check`: build, full Vitest (38 files) and distribution verification.
- `node scripts/check-ai-infra.js`: docs/links/version facts/line budgets.
- Benchmarks on the final build: [`../benchmarks/v1.8-live-results.md`](../benchmarks/v1.8-live-results.md) (helper/menu harness, 3 runs with plain, v1.0, v1.3, v1.7.1 and v1.8.0, including the BodyHands/cold-miss probe) and [`../benchmarks/v1.8-regression-results.md`](../benchmarks/v1.8-regression-results.md) (chat/action harness, 3 runs with the same five variants). All are headless Chrome on the live R135 page with a synthetic player and synthetic online target, **not logged in**. Live logged-in gameplay, real addons, real desktop feel, Violentmonkey installation and real network/server timing are **NOT TESTED**.
- Exact artifact hash/size, test counts and benchmark numbers live only in [`../AI/CURRENT-STATE.md`](../AI/CURRENT-STATE.md) and the benchmark reports.
