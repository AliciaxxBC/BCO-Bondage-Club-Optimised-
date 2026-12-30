# BCO Design Decisions

Durable decisions with date, context and consequence. New architectural choices add a short entry here. Detailed history stays in [`../../PROGRESS.md`](../../PROGRESS.md).

| # | Date | Decision | Context and consequence |
| --- | --- | --- | --- |
| 1 | v1.2 | `ChatRoomLastMessage` stays game-owned and is never trimmed | v1.1's 200-entry cap broke R135 auto-punish items that read the growing length as a speech counter and cut PageUp/PageDown history. Removed the `ChatRoomSendChat` history hook and cap. |
| 2 | v1.2 | Collapsed chat sections are protected | Uncollapsing must show the same messages and counters; the 50-message bound counts only unprotected messages. Cost: DOM can exceed 50 while collapsed by design. |
| 3 | v1.3 | Menus stay mostly game-driven; only bounded caches and one narrow helper fast path | `AssetGetAllAppearanceForCharacter` cache, reused collator, and `InventoryAllow` helper snapshot. Do not cache `CharacterRefresh` or skip validation. |
| 4 | v1.4 | Cache budget is soft headroom and an upper guardrail | 300 MiB total with 60/60/35/110/35 MiB category starting targets; no dummy allocation. Shipped caches cap far lower. Estimates are not measured RAM. |
| 5 | v1.4 | Preview warming uses only the game's image loader | Shared game cache avoids duplicate fetch/decode; BCO never creates `Image` objects, calls `.decode()`, or deletes/clears/unloads game entries. |
| 6 | v1.5 | Warm-up never selects synchronously in `DialogInventoryBuild` | v1.4 built up to 27 preview URLs and enqueued them on every Appearance equip, then decoded images during clicks. Request-only hook + incremental idle slices + interaction quiet pause. |
| 7 | v1.5 | Central bounded idle scheduler with strict genuine-idle policy | One handle, passive input listeners, `WARMUP_INTERACTION_QUIET_MS` quiet window, adaptive selection batch (`WARMUP_SELECT_BATCH_ITEMS`), 2–4 ms slice target, busy/hidden deferral, stale cancellation. Timeout-only callbacks (`didTimeout`) are deferred without work or retry timer; re-armed by the next request or input event. No `setTimeout` work slices or permanent timers. |
| 8 | v1.5 | Fast paths check an addon compatibility gate | Any external hook or SDK patch on a fast-path target makes BCO delegate `next(args)`. Metadata is read lazily at most every `ADDON_COMPAT_REFRESH_MS` (2 s); absence/errors mean delegate. Trade-off: lost fast-path gain while such addons are active, and up to 2 s detection delay for late addons. |
| 9 | v1.5 | Runtime queue idle skip is gated too; no early queue wake-up was added | R135 pumps the queue every frame and after every send. A queued message waits only for the rate-limit window or the next pump; BCO adds no timers, resends, retries or alternate pumps. |
| 10 | v1.5 | `InventoryReplaceAppearance` validation stays single-pass and narrow | One pass per input/output side checks the same reference, order, asset and normalization conditions. Microbenchmark shows lower validation cost than v1.4, with unchanged fallback safety. |
| 11 | v1.5 | Permanent AI engineering system | `AGENTS.md` entry point, `AI/` knowledge base, 9 workflows, 8 on-demand skills, short handoff checkpoint, `scripts/check-ai-infra.js` validator, and one source of truth for live facts. |
