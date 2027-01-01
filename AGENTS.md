# BCO Agent Instructions

BCO (Bondage Club Optimised) is a standalone Violentmonkey userscript for Bondage Club. It makes the game do **less unnecessary work** without changing gameplay, appearance, animations, chat, menus, protocol behaviour or addon behaviour.

**Same game. Same appearance. Same functionality. Same addon behaviour. Less wasted work.**

Read this file first. For live versions, commit state, test counts and benchmark numbers, read [`AI/CURRENT-STATE.md`](AI/CURRENT-STATE.md). Never copy live numbers into other docs.

## Non-negotiable rules

1. **Preserve the game.** Never skip validation, appearance updates, character updates, event order, required refreshes, animations, effects, quality, sorting, previews, messages, replies or counters. Optimise unnecessary work, not real work.
2. **Evidence first.** Every change needs a verified source-level reason, a safe minimal implementation, tests and measured before/after evidence where possible. Never invent a percentage or label synthetic data as live gameplay.
3. **Event-driven and bounded.** No permanent timers, polling loops or always-on rAF loops. Every long-lived structure is bounded by a constant in `src/shared/constants.js`. No duplicate hooks or listeners.
4. **No protocol or traffic changes.** No retries, resends, duplicate sends, reordered messages, rate-limit bypass or hidden errors. Networking is observation only.
5. **Official Mod SDK v1.2.0 only.** Register `BCO` once with `registerMod`. Hook only through `api.hookFunction` via `ctx.hook`. Never call `patchFunction`, never mutate `window.bcModSdk`, never hide SDK warnings. Missing targets are skipped gracefully.
6. **Addon compatibility first.** One owner per target. If another addon hooks a target, a fast path must not skip its hook: delegate `next(args)`. Use the shared compatibility gate. See [`AI/HOOK-COMPATIBILITY.md`](AI/HOOK-COMPATIBILITY.md).
7. **Shared caches only where safe.** Reuse the game's own caches and loaders. Never create duplicate `Image` objects or call `.decode()`. Never delete, clear or unload game-owned caches. Never allocate dummy data to fill a budget.
8. **Minimal scope and honesty.** No UI, settings, dashboard, public API additions or new dependencies unless clearly required. Report failures and unverified areas honestly. Use no `eval` or `innerHTML` in BCO code.

## Repository and runtime

- Repository: `https://github.com/AliciaxxBC/BCO-Bondage-Club-Optimised-`, branch `main`.
- Production artifact: `dist/bco.user.js`, built by `scripts/build.mjs`; never hand-edit it.
- Runtime target: Bondage Club R135 (master source R136Alpha1), official Mod SDK v1.2.0.
- Stack: ESM JavaScript, zero runtime dependencies (dev: esbuild, vitest, jsdom).
- Raw artifact URL: `https://raw.githubusercontent.com/AliciaxxBC/BCO-Bondage-Club-Optimised-/main/dist/bco.user.js`.
- Exact version, commit, module count, hook count, test results and artifact hash: [`AI/CURRENT-STATE.md`](AI/CURRENT-STATE.md).

## Architecture and ownership

Seven modules run behind one SDK registration: `chat-retention`, `memory`, `rendering-text`, `runtime`, `networking`, `menu-cache`, `menu-preload` (18 SDK hooks). The optional `warmup`/`images`/`warmup-scheduler` source is **not imported in production since v1.5.1**; the `rendering` input module was removed in v1.6.1. Since v1.7.0 `menu-cache` also hooks `CharacterLoadEffect` and `PoseRefresh` for the shared `InventoryAllow` helper only. Details: [`AI/ARCHITECTURE.md`](AI/ARCHITECTURE.md), [`docs/INTEGRATION-CONTRACT.md`](docs/INTEGRATION-CONTRACT.md) and [`docs/V17-CONTRACT.md`](docs/V17-CONTRACT.md).

| Area | Owns |
| --- | --- |
| Lead integrator | `src/entry/`, `src/core/`, `src/shared/`, root docs, `docs/`, `AI/`, `.agents/`, `scripts/`, `dist/`, versioning, release |
| Chat specialist | `src/optimisations/chat/`, `tests/chat/` |
| Rendering specialist | `src/optimisations/rendering/`, `tests/rendering/` |
| Runtime / networking | `src/optimisations/runtime/`, `src/optimisations/networking/`, `tests/runtime/`, `tests/networking/` |
| Memory specialist | `src/optimisations/memory/`, `tests/memory/` |
| Menu / preload specialist | `src/optimisations/menus/`, `src/optimisations/preload/`, `tests/menus/`, `tests/preload/` |
| Cache / warm-up specialist | `src/shared/cache-manager.js`, `src/shared/warmup-scheduler.js`, `src/optimisations/images/`, `src/optimisations/warmup/`, `tests/cache/`, `tests/images/`, `tests/warmup/` |
| Verification specialist | `tests/helpers/`, `tests/integration/`, `scripts/benchmark*.mjs`, `benchmarks/` |
| Auditor | Read-only review; reports findings to the lead |

Workers edit only their scope. The lead defines shared interfaces before parallel work, reviews all output, wires modules, builds, benchmarks, audits, commits and pushes.

## Module and hook contract

- A module is `{ id, init(ctx), dispose?, getStats?, clearCache?, publicApi? }`. `init(ctx)` must not throw. One failing module must not stop the others.
- `ctx` provides `win`, `api`, `caches`, `compat`, `hook(target, priority, callback)`, `onDispose(fn)`, `diagnostics`, `now()`.
- `ctx.compat.isTargetExclusive(target)` is true only when the SDK metadata shows no external hook or patch on that target. Fast paths must call it and delegate to `next(args)` when false, missing or throwing. Absent `compat` in standalone unit tests keeps the old fast path.
- Hooks preserve `this`, arguments, return values and base errors. Call `next(args)` once unless a documented, gated fast path explicitly skips it.
- Production uses the light hook adapter (`lightHooks: true` in `src/core/bootstrap.js`): production callbacks must stay synchronous, catch and isolate their own BCO work errors, and either call `next(args)` once or take an internally guarded fast path. Base and external addon errors must propagate. The default defensive adapter remains for generic hooks/tests. Never add a production callback that relies on the central wrapper for error isolation.
- One owner per target is declared in `src/core/hooks.js` (`HOOK_POLICIES`). Update that map and the hook table when ownership changes.
- Unit tests use a fake `ctx` and never import `src/core/`. Bounds live only in `src/shared/constants.js`.

## Performance and responsiveness rules

- **Chat input runs vanilla since v1.6.1.** BCO does not hook `ChatRoomChatInputChangeHandler`; R135 runs its synchronous handler for every input event. Never add an animation-frame deferral around input: v1.6.0's coalescer delayed visible input by a frame in the headless probe even though it reduced handler calls.
- **Chat retention runs after the base append and prunes in batches.** `ChatRoomAppendChat` must call `next(args)` before retiring messages; removing DOM before the game append forces extra browser layout. Batch size is `CHAT_PRUNE_BATCH_MESSAGES` (25), so the unprotected active log holds 50–74 messages and is exactly 50 at batch boundaries. Never prune a collapsed section; skipped pruning after an uncollapse append is intentional. See `chat-performance`.
- **Helper derived-state cache is narrow and gated (v1.7.0).** `CharacterLoadEffect` and `PoseRefresh` fast paths exist only for the shared `InventoryAllow` helper and skip base work only after a full input snapshot check. Every other character delegates. Hits return fresh arrays/objects; base errors propagate and invalidate the snapshot; non-helper calls read no compat state or window data. Keep `CharacterRefresh` unhooked.
- **Production has no preview warm-up since v1.5.1.** R135 `ImageCache` marks characters wearing a newly loaded asset `MustDraw = true`; background preview loads can therefore add redraw work during play. Do not import or register the optional `warmup` module without new live interaction evidence and a design that avoids that redraw churn. Never do preview-path, hidden-check, URL or queue work synchronously inside an interaction hook such as `DialogInventoryBuild`. `menu-preload` yields permanently when the browser offers no genuine idle (timeout-only callback); do not add retry timers for it.
- The optional disabled warm-up experiment uses `src/shared/warmup-scheduler.js`: one handle, target 2–4 ms per slice (`WARMUP_TASK_BUDGET_MS`), adaptive selection batches, pause during active input (`WARMUP_INTERACTION_QUIET_MS`), screen loading, hidden documents and when the browser gives no genuine idle time; timeout callbacks defer with no work or retry timer. If ever re-enabled, cancel stale work on context change, room leave and dispose.
- Cache only expensive, frequently reused work. Keep hits cheap; no expensive validation on every call. Invalidate on inventory, appearance, asset table, screen, room, addon mutation, disposal and version change. If validity is uncertain, call the base function.
- The configured cache budget is soft headroom, never a fill target. Report BCO-managed estimates separately from JS heap and browser memory.
- Keep main-thread work small and non-recurring. Measure task duration; split, defer or remove work that regularly exceeds the budget.

Details and anti-patterns: [`AI/PERFORMANCE-RULES.md`](AI/PERFORMANCE-RULES.md) and [`AI/KNOWN-PITFALLS.md`](AI/KNOWN-PITFALLS.md).

## Skills and workflows

Read only the skills and workflows that match the task. Paths:

- Skills (`.agents/skills/<name>/SKILL.md`): [`.agents/skills/performance-engineering/SKILL.md`](.agents/skills/performance-engineering/SKILL.md), [`.agents/skills/chat-performance/SKILL.md`](.agents/skills/chat-performance/SKILL.md), [`.agents/skills/action-appearance-performance/SKILL.md`](.agents/skills/action-appearance-performance/SKILL.md), [`.agents/skills/bc-source-analysis/SKILL.md`](.agents/skills/bc-source-analysis/SKILL.md), [`.agents/skills/mod-sdk-compatibility/SKILL.md`](.agents/skills/mod-sdk-compatibility/SKILL.md), [`.agents/skills/cache-and-memory/SKILL.md`](.agents/skills/cache-and-memory/SKILL.md), [`.agents/skills/browser-runtime-profiling/SKILL.md`](.agents/skills/browser-runtime-profiling/SKILL.md), [`.agents/skills/benchmarking/SKILL.md`](.agents/skills/benchmarking/SKILL.md), [`.agents/skills/code-auditing/SKILL.md`](.agents/skills/code-auditing/SKILL.md), [`.agents/skills/release-management/SKILL.md`](.agents/skills/release-management/SKILL.md).
- Workflows in `AI/workflows/`: [`task-investigation.md`](AI/workflows/task-investigation.md), [`bug-investigation.md`](AI/workflows/bug-investigation.md), [`performance-investigation.md`](AI/workflows/performance-investigation.md), [`performance-implementation.md`](AI/workflows/performance-implementation.md), [`addon-compatibility-review.md`](AI/workflows/addon-compatibility-review.md), [`benchmark-and-regression.md`](AI/workflows/benchmark-and-regression.md), [`independent-review.md`](AI/workflows/independent-review.md), [`release-verification.md`](AI/workflows/release-verification.md), [`agent-handoff.md`](AI/workflows/agent-handoff.md).

Skill names: `performance-engineering`, `chat-performance`, `action-appearance-performance`, `bc-source-analysis`, `mod-sdk-compatibility`, `cache-and-memory`, `browser-runtime-profiling`, `benchmarking`, `code-auditing`, `release-management`.

## Commands

```bash
npm run check                 # build + full Vitest suite + distribution verification
npm test                      # build + Vitest
npx vitest run tests/menus    # focused tests
npm run build                 # rebuild dist/bco.user.js from source
npm run verify                # distribution checks (node scripts/verify-dist.mjs)
npm run benchmark:browser     # headless Chromium layout proxy -> benchmarks/browser-results.md
node --expose-gc scripts/benchmark.mjs
node scripts/benchmark-v15.mjs            # synthetic v1.5 microbenchmarks (historical helper surface)
BCO_V16_VARIANTS='plain=none;v1.2=git:cf895db;v1.5.1=git:ab4b1a3;candidate=file:dist/bco.user.js' BCO_V16_CHAT_SAMPLES=24 BCO_V16_WRAP_ROUNDS=8 BCO_V16_ACTION_SAMPLES=12 BCO_V16_GAP_MS=250 BCO_V16_OUT=benchmarks/v1.6-live-raw.json node scripts/benchmark-live-v16.mjs  # historical v1.6.0 comparison
BCO_V17_VARIANTS='plain=none;v1.6.1=git:f75b40f;candidate=file:dist/bco.user.js' BCO_V17_SAMPLES=12 BCO_V17_FRAMES=120 BCO_V17_OUT=benchmarks/v1.7-live-raw.json node scripts/benchmark-live-v17.mjs  # headless live R135 other-player/helper cache (not logged in)
BCO_V161_VARIANTS='plain=none;v1.6.1=git:f75b40f;candidate=file:dist/bco.user.js' BCO_V161_CHAT_SAMPLES=24 BCO_V161_WRAP_ROUNDS=8 BCO_V161_ACTION_SAMPLES=12 BCO_V161_GAP_MS=250 BCO_V161_OUT=benchmarks/v1.7-regression-raw.json node scripts/benchmark-live-v161.mjs  # v1.7 chat/action regression check vs v1.6.1 (headless R135, not logged in)
BCO_V161_VARIANTS='plain=none;v1.6.0=git:633fee1;candidate=file:dist/bco.user.js' BCO_V161_CHAT_SAMPLES=24 BCO_V161_WRAP_ROUNDS=8 BCO_V161_ACTION_SAMPLES=12 BCO_V161_GAP_MS=250 BCO_V161_OUT=benchmarks/v1.6.1-live-raw.json node scripts/benchmark-live-v161.mjs  # v1.6.1 chat/action harness (historical baseline; not logged in); add BCO_V161_ADDON=1 for simulated Mod SDK addon mode
node scripts/check-ai-infra.js            # AI knowledge-base validator
```

Evidence levels are always separated: source inspection, unit tests, JSDOM simulation, Node synthetic benchmark, headless browser proxy, live R135 page with synthetic player (not signed in), live logged-in gameplay, real addon install. If it was not observed, write **NOT TESTED**.

## Current state, history and handoff

- [`AI/CURRENT-STATE.md`](AI/CURRENT-STATE.md): verified current snapshot (single source of live numbers).
- [`AI/OPTIMISATION-MAP.md`](AI/OPTIMISATION-MAP.md): what each module optimises, invalidates and tests.
- [`AI/DECISIONS/README.md`](AI/DECISIONS/README.md): durable design decisions.
- [`PROGRESS.md`](PROGRESS.md): detailed history per release.
- [`AI_STATE.txt`](AI_STATE.txt): short orientation pointer for older agent tools.
- [`AI/TASK-HANDOFF.md`](AI/TASK-HANDOFF.md): short checkpoint (60 lines or fewer) for interrupted work; clear it when done. Follow [`AI/workflows/agent-handoff.md`](AI/workflows/agent-handoff.md).

To resume: read this file, `AI/CURRENT-STATE.md` and `AI/TASK-HANDOFF.md`; check `git status`, `git branch --show-current` and `git log --oneline -5`; re-read the source named in the checkpoint before editing. Never trust old summaries over source.

## Release checklist (short)

1. Inspect Git state and remote; never discard user work, force-push or reset.
2. Update `src/shared/constants.js`, `package.json` and `package-lock.json` together.
3. Update affected code, tests, `AI/` maps, `AI/CURRENT-STATE.md`, `PROGRESS.md`, `README.md`, `docs/` and the current contract (`docs/V17-CONTRACT.md`; `docs/V16-CONTRACT.md` is historical).
4. Run `npm run check`; run focused tests and the relevant benchmarks on the final build; run `node scripts/check-ai-infra.js`.
5. Run one independent read-only audit; fix worthwhile findings and re-check.
6. Inspect the full diff; commit source, tests, docs and generated `dist/bco.user.js` together.
7. Push `main` only after checks pass; verify remote SHA and raw artifact bytes with `node scripts/verify-dist.mjs --remote`.
8. Report observed results only, with evidence levels, limitations and remaining risks.
