# Workflow — Benchmark and Regression

Goal: produce trustworthy before/after evidence and catch regressions outside the primary fix.

## 1. Choose the right measurement level

| Level | Tool | What it shows | Limit |
| --- | --- | --- | --- |
| Synthetic Node | `node scripts/benchmark-v15.mjs` | Validation, sort, cache, selection and scheduler costs on deterministic data | Not game rendering or interaction |
| Integration simulation | `npx vitest run tests/integration` | Correct call order, cache/compat/lifecycle behaviour in JSDOM | Not live game timing |
| Headless browser proxy | `npm run benchmark:browser` | Layout proxy for chat log workloads | No BCO script time, no game |
| JSDOM benchmark | `node --expose-gc scripts/benchmark.mjs` | Chat/render/runtime/memory workloads | JSDOM is not a browser layout engine |
| Live R135 headless page (focused v1.7) | `BCO_V17_VARIANTS='plain=none;v1.6.1=git:f75b40f;candidate=file:dist/bco.user.js' BCO_V17_SAMPLES=12 BCO_V17_FRAMES=120 BCO_V17_OUT=benchmarks/v1.7-live-raw.json node scripts/benchmark-live-v17.mjs` | Headless Chrome on real R135, not logged in, seeded synthetic player and synthetic online target: other-player/helper validation and restriction-apply path around cached helper `CharacterLoadEffect`/`PoseRefresh` | Not logged-in gameplay, not real addons, not user hardware |
| Live R135 headless page (chat/action, v1.6.1 harness) | `BCO_V161_VARIANTS='plain=none;v1.6.0=git:633fee1;candidate=file:dist/bco.user.js' BCO_V161_CHAT_SAMPLES=24 BCO_V161_WRAP_ROUNDS=8 BCO_V161_ACTION_SAMPLES=12 BCO_V161_GAP_MS=250 BCO_V161_OUT=benchmarks/v1.6.1-live-raw.json node scripts/benchmark-live-v161.mjs` | Headless Chrome on real R135, not logged in, synthetic player/room: event-to-visible input, chat/append/display/receive, actions, `CharacterRefresh`, simulated addon mode (`BCO_V161_ADDON=1`) | Not logged-in gameplay, not real addons, not user hardware; chat/action baseline from v1.6.1 |
| Live logged-in gameplay | manual | Real experience | Only claim if actually observed |

Always state which level produced each number.

## 2. Preserve the baseline

- Use the verified previous artifact (`git show <commit>:dist/bco.user.js`) or `BCO_V14_ARTIFACT`.
- Never compare against a dirty working tree or an unverified build. Record artifact hashes/sizes for both variants.
- If remote/main changed, inspect first; do not assume it equals the local baseline.

## 3. Run the live R135 harness

For v1.7.0 the baseline is the verified v1.6.1 artifact at `f75b40f`. Command after the final build:

```bash
node scripts/build.mjs
BCO_V17_VARIANTS='plain=none;v1.6.1=git:f75b40f;candidate=file:dist/bco.user.js' \
BCO_V17_SAMPLES=12 BCO_V17_FRAMES=120 BCO_V17_OUT=benchmarks/v1.7-live-raw.json \
  node scripts/benchmark-live-v17.mjs
```

Key v1.7 env options: `BCO_V17_VARIANTS` (`label=none`, `label=git:<ref>[:path]` or `label=file:<path>`), `BCO_V17_SAMPLES` (default 12, range 3–30), `BCO_V17_GAP_MS` (default 50), `BCO_V17_FRAMES` (default 120, range 20–600), `BCO_V17_OUT`, `BCO_BROWSER`. The v1.6.1 chat/action harness remains available with `BCO_V161_*` options for full chat/action evidence; the v1.5 scripts/reports are historical only. See `benchmarks/methodology.md`.

Check that it:
- compares the real R135 other-player/helper validation and restriction-apply path (`InventoryAllow`/`InventoryDisallow`, cached helper `CharacterLoadEffect`/`PoseRefresh`, `InventoryReplaceAppearance`, `CharacterRefresh`) plus digest/struggle/apply equality checks;
- exercises the changed helper cache with samples and reports helper base-call savings/equality, not just loop time;
- reports startup hook/module counts (v1.7.0: 7 modules / 18 hooks, 8 gated skip fast paths, no `warmup`, no `DialogInventoryBuild` hook, no `ChatRoomChatInputChangeHandler` hook); warm-up stats are absent when the module is not registered;
- records cache estimates, heap snapshots separately, errors/warnings, correctness checks and no network sends;
- writes raw JSON to `BCO_V17_OUT` (for v1.7.0 use benchmarks/v1.7-live-raw.json).

Write the final report to a new versioned file (v1.7.0 uses `benchmarks/v1.7-live-results.md`; never overwrite historical reports), including all artifact hashes, environment, sample counts, medians and spread. Do not invent numbers; if evidence is missing, say so.

## 4. Regression checklist (previous verified release → candidate)

| Area | Acceptance |
| --- | --- |
| Tying menu open | No regression |
| Item selection | Faster or unchanged |
| Item equip/apply | Primary improvement target |
| Character refresh | No regression |
| Appearance cache | Useful hit/miss; fresh outputs equal base |
| Inventory sorting | No regression; equal order |
| First / repeat menu open | Preserve v1.3 gains |
| Helper derived-state cache (v1.7) | Hits only for `InventoryAllow`; exact input validation; fresh outputs; base errors propagate/invalidate; non-helper calls untouched; compat gate per target |
| Preview warm-up | Not registered in production since v1.5.1; no warm-up hook, listener, idle handle or preview work |
| CPU task duration | No user-perceptible jank; no long-task increase in the same run |
| Memory | Bounded and stable; no leak/pressure events |
| Queue | Ordering, rate limit and no duplicate sends unchanged |
| Long session | No progressive slowdown (accelerated memory tests) |

Run `npx vitest run tests/memory` for long-session/cleanup checks; run `npm run check` for the full build/test/dist gate.

## 5. Report honestly

- Report n, median, spread/min/max and environment. Avoid single-sample claims.
- If a result is neutral or worse, say so and explain what is required game work versus BCO cost.
- Never call synthetic/JSDOM/headless numbers live gameplay. Never invent an overall speed percentage.
- Keep historical benchmark reports; do not overwrite v1.3/v1.4/v1.5 reports with newer artifact data.

## Completion criteria

- Final build is benchmarked against the verified baseline artifact in the same run.
- Results are written to the versioned reports with artifact hash/version, n, median, spread, environment and evidence level; no DRAFT marker remains.
- Required comparison rows are covered or explicitly marked not measured; tests/build checks pass on the same build.
