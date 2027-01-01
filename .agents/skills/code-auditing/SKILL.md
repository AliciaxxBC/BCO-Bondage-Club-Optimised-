---
name: code-auditing
description: Use for independent read-only review of BCO changes and releases. Covers adversarial checks, severity classes, evidence and the fix loop.
---

# Code Auditing

Use this skill when reviewing a BCO change set or preparing for the release audit.

## Stance

Review as if you are trying to find a reason not to release. Be independent of implementation decisions. Read the code, diff, tests, benchmarks and docs yourself; do not trust summaries. Change no files during the audit.

## Inputs

- Original task and acceptance criteria; verified baseline commit/artifact.
- Final integrated source and complete diff including untracked files.
- Test results, build/distribution checks, benchmark reports/raw data.
- Compatibility findings, hook ownership, architecture maps.
- Known limitations and unverified areas.

## Checks

1. **Correctness:** item order, validation, refresh calls, return values, base errors, visuals, chat retention, replies, menus, protocol. For v1.7 verify the helper derived-state cache: only `InventoryAllow` hits; all base inputs are validated (items/assets, property precedence, pose arrays/validity, `PoseRecord`, full `PoseFemale3DCG` category sequence, dependency-aware previous `PoseMapping` fallback); truthy `BodyHands` hits replay the exact R135 legacy delete on the validated old mapping and fall back to base if delete/assignment throws (v1.7.1; blanket delegation is the v1.7.0 regression); inputs are read after a successful base (old pose fallbacks before base); invalid pose inputs are never cached; hits return fresh outputs; base errors propagate and invalidate; non-helper calls have no compat/window reads or counter changes. For v1.7.1 also check: `InventoryReplaceAppearance` Asset membership Set invalidation; lexical `ServerSendRateLimitQueue` preference over window shadows; nested `ServerDisconnect` delegates and counts once with bounded reason notes; normal room leave keeps `Online-*` up to 128 and calls base cleanup above it; queued echo entries without `MsgId` expire only when a readable queue no longer holds the payload. Keep v1.6 chat checks (post-append 50–74 batch window, protection, no loss/reorder/duplication, archive/reply/search).
2. **Equip/chats responsiveness:** look for new slowdowns hidden behind a good microbenchmark. Check synchronous hook work, background work during input (R135 `MustDraw` redraws; `menu-preload` stops on timeout-only idle), long tasks. Production has no preview warm-up and v1.8.0 must keep the unused warm-up source/tests/limits deleted: confirm there is no `warmup` module, `DialogInventoryBuild` hook or policy entry, warm-up listener, image-warm cache category or preview idle callback. Confirm chat input is not hooked or deferred (7 modules / 18 hooks and 8 gated skip fast paths; no `ChatRoomChatInputChangeHandler` hook) and that production light-hook callbacks self-isolate their own BCO errors while base/addon errors propagate. Confirm `CharacterRefresh` remains unhooked.
3. **CPU:** slice budgets, polling/timers, allocations, scans, cache validation cost vs recomputation, monitor overhead.
4. **Memory:** bounds, dummy allocation, cache estimates vs real memory, eviction, room/session scope, leaks.
5. **Preview warm-up absence:** no preview selection, URL/image requests, background image loads, image cache mutation or `DialogInventoryBuild` hook. `menu-preload` yields on timeout-only idle and cancels on dispose.
6. **Cache invalidation:** inventory/appearance/asset/screen/room/addon/dispose; fresh copies; uncertainty falls back to base.
7. **Addon compatibility:** every skip fast path gated (eight hooks: `fragmentText`, `GetWrapTextSize`, `ServerSendQueueProcess`, `AssetGetAllAppearanceForCharacter`, `DialogInventorySort`, `InventoryReplaceAppearance`, `CharacterLoadEffect`, `PoseRefresh`; each target separately); external hooks before/after BCO, outer/inner priority, patches, errors; no per-interaction scan. `CharacterLoadEffect`/`PoseRefresh` external hooks must disable only that target's helper fast path. Simulated hooks must not be described as real addon installs; real CRABS/BCX/BCTweaks remain **NOT TESTED** unless observed. Check the reply click listener is scoped to `#chat-room-reply-indicator` once available and removed on dispose.
8. **SDK chaining:** one registration, `hookFunction` only, `this`/args/result/errors, missing targets, dispose removes hooks.
9. **Queue:** order, 14/1200 ms rate limit, no duplicates/resends/timers/protocol changes.
10. **Long session/lifecycle:** cleanup of timers/listeners/promises, re-init, accelerated memory tests, no progressive leak.
11. **Benchmarks:** right artifacts/hashes, sample counts, spread, no excluded work, no synthetic data called live.
12. **Build/dist:** artifact generated from source, version consistent, metadata, integrity checks, remote verification.
13. **Docs:** accurate claims, evidence levels, no stale current facts or invented numbers.

## Adversarial questions

- Does a cache hit skip another addon's hook? Does a fast-path validation cost more than the base work?
- For v1.7 helper cache: can a stale effect/pose snapshot survive an in-place property, pose catalog, `PoseRecord` or old-`PoseMapping` fallback change? Can caller mutation poison a later hit? Are non-helper calls still zero-cost?
- Does any preview/image warm-up run in production? It must not: the unused source was deleted in v1.8.0 and nothing may schedule preview image loads or select preview URLs during interaction.
- Can an exception escape a hook or hide a base error? Can a missing target break init?
- Is any timer/rAF/listener left after dispose or room change? Is pending state bounded?
- Does the fix change `CharacterRefresh`, inventory order, visuals or server messages?
- Does the test merely assert a mock was called without exercising the real path?
- Do benchmark numbers come from a different build than the committed artifact?

## Findings and fix loop

Classify: **P0** release blocker (correctness/compatibility/protocol), **P1** important performance/reliability defect, **P2** meaningful improvement/missing coverage, **P3** optional. Give exact file/line references and evidence.

Fix valid P0/P1 and worthwhile P2 findings with the smallest safe change, add regression coverage, re-run affected checks/benchmarks, and record resolved and remaining findings. Do not repeatedly re-spawn the auditor for the same task.
