# Workflow — Benchmark and Regression

Goal: produce trustworthy before/after evidence and catch regressions outside the primary fix.

## 1. Choose the right measurement level

| Level | Tool | What it shows | Limit |
| --- | --- | --- | --- |
| Integration simulation | `npx vitest run tests/integration` | Correct call order, cache/compat/lifecycle behaviour in JSDOM | Not live game timing |
| Headless browser proxy | `npm run benchmark:browser` | Layout proxy for chat log workloads | No BCO script time, no game |
| JSDOM benchmark | `node --expose-gc scripts/benchmark.mjs` | Chat/render/runtime/memory workloads | JSDOM is not a browser layout engine |
| Live R135 headless page (focused helper/menu) | `scripts/benchmark-live-v17.mjs` | Headless Chrome on real R135, not logged in, seeded synthetic player and synthetic online target: helper validation, restriction-apply, BodyHands/cold-miss (`BCO_V17_EXTRA=1`) | Not logged-in gameplay, not real addons, not user hardware |
| Live R135 headless page (chat/action) | `scripts/benchmark-live-v161.mjs` | Headless Chrome on real R135, not logged in, synthetic player/room: event-to-visible input, chat/append/display/receive, actions, `CharacterRefresh`, simulated addon mode (`BCO_V161_ADDON=1`) | Not logged-in gameplay, not real addons, not user hardware |
| Live logged-in gameplay | manual | Real experience | Only claim if actually observed |

Always state which level produced each number.

## 2. Preserve the baseline

- Use verified reference artifacts: FAST A v1.0.0 `11d6b64`, FAST B v1.3.0 `d3ad7eb`, the previous release (for v1.8.0 that is the reconstructed v1.7.1 working-tree bundle saved outside the repository; `dist` is not versioned in git), and the candidate `file:dist/bco.user.js`.
- Never compare against a hand-edited dist or an unverified build. Record artifact hashes/sizes for every variant from the raw JSON.
- If remote/main changed, inspect first; do not assume it equals the local baseline.
- Rotate variant order across repeated runs and give each variant a fresh browser profile.

## 3. Run the live R135 harnesses

For v1.8.0 the commands after the final build are:

```bash
node scripts/build.mjs
BCO_V17_VARIANTS='plain=none;v1.0=git:11d6b64;v1.3=git:d3ad7eb;v1.7.1=file:<path>;v1.8.0=file:dist/bco.user.js' \
BCO_V17_SAMPLES=12 BCO_V17_FRAMES=120 BCO_V17_EXTRA=1 \
BCO_V17_OUT=benchmarks/v1.8-v17-raw-1.json \
  node scripts/benchmark-live-v17.mjs
BCO_V161_VARIANTS='plain=none;v1.0=git:11d6b64;v1.3=git:d3ad7eb;v1.7.1=file:<path>;v1.8.0=file:dist/bco.user.js' \
BCO_V161_CHAT_SAMPLES=24 BCO_V161_WRAP_ROUNDS=8 BCO_V161_ACTION_SAMPLES=12 \
BCO_V161_GAP_MS=250 BCO_V161_OUT=benchmarks/v1.8-v161-raw-1.json \
  node scripts/benchmark-live-v161.mjs
```

Repeat each run three times with rotated variant order (`-1`, `-2`, `-3`). Env options:

- `BCO_V17_VARIANTS`, `BCO_V17_SAMPLES` (default 12, range 3–30), `BCO_V17_GAP_MS` (default 50), `BCO_V17_FRAMES` (default 120, range 20–600), `BCO_V17_OUT`, `BCO_BROWSER`, `BCO_V17_EXTRA=1` (adds real BodyHands helper and cold-miss loops), `BCO_V17_EXTRA_ONLY=1`.
- `BCO_V161_VARIANTS`, `BCO_V161_CHAT_SAMPLES` (default 24), `BCO_V161_WRAP_ROUNDS` (default 8), `BCO_V161_ACTION_SAMPLES` (default 12), `BCO_V161_GAP_MS` (default 250), `BCO_V161_OUT`, `BCO_V161_ADDON=1`, `BCO_V161_SKIP_CHAT`, `BCO_V161_SKIP_ACTION`, `BCO_BROWSER`.

Check that the harness:
- compares the real R135 helper/menu path and the chat/action path plus digest/struggle/apply equality checks;
- exercises changed code with samples and reports helper base-call savings/equality, not just loop time;
- reports startup hook/module counts (v1.8.0: 7 modules / 18 hooks, 8 gated skip fast paths, no `DialogInventoryBuild`/`ChatRoomChatInputChangeHandler` hook, no `warmup` module);
- records cache estimates, heap snapshots separately, errors/warnings, correctness checks and network sends;
- writes raw JSON to `BCO_V17_OUT` / `BCO_V161_OUT` and shows artifact bytes/sha256 per variant.

Write final reports to new versioned files (`benchmarks/v1.8-live-results.md`, `benchmarks/v1.8-regression-results.md`; never overwrite historical reports), including artifact hashes, environment, sample counts, medians, p95 and spread. Do not invent numbers; if evidence is missing, say so.

## 4. Regression checklist (references → candidate)

| Area | Acceptance |
| --- | --- |
| Tying menu open | No regression |
| Item selection | Faster or unchanged |
| Item equip/apply | Primary improvement target |
| Character refresh | No regression; exactly one base call per ordinary action, BCO adds none |
| Appearance cache | Useful hit/miss; fresh outputs equal base |
| Inventory sorting | No regression; equal order |
| First / repeat menu open | Preserve v1.3 gains |
| Helper derived-state cache | Hits only for `InventoryAllow`; exact input validation; fresh outputs; base errors propagate/invalidate; non-helper calls untouched; compat gate per target; real BodyHands hits replay the legacy delete with 0 base pose calls; cold misses still call base effect/pose once per sample |
| Preview warm-up | Absent: no `warmup` module/source, no `DialogInventoryBuild` hook, no warm-up listener/idle handle/preview work |
| Shared-path fixes (v1.7.1) | Lexical `ServerSendRateLimitQueue` preferred over window shadow; nested disconnect counted once with bounded reason notes; `Online-*` reuse kept ≤128 on normal leave and base delete above it; queued no-`MsgId` echo expires only when readable queue drops it; Asset membership Set rebuilt on table change |
| Chat input | Immediate/synchronous; no rAF pending; base passes equal input events; old v1.0/v1.3 show the rAF delay that v1.6.1+ removed |
| Chat retention | Post-append batched, active window 50–74, protected collapsed sections, archive/reply/search intact |
| CPU task duration | No user-perceptible jank; no long-task increase in the same run |
| Memory | Bounded and stable; no leak/pressure events |
| Queue | Ordering, rate limit and no duplicate sends unchanged |
| Long session | No progressive slowdown (accelerated memory tests) |

Run `npx vitest run tests/memory` for long-session/cleanup checks; run `npm run check` for the full build/test/dist gate.

## 5. Report honestly

- Report n, median, p95, spread/min/max and environment. Avoid single-sample claims.
- If a result is neutral or worse, say so and explain what is required game work versus BCO cost.
- Never call synthetic/JSDOM/headless numbers live gameplay. Never invent an overall speed percentage.
- Keep historical benchmark reports; do not overwrite earlier reports with newer artifact data.

## Completion criteria

- Final build is benchmarked against verified reference artifacts in the same run.
- Results are written to versioned reports with artifact hashes/versions, n, median, p95, spread, environment and evidence level; no DRAFT marker remains.
- Required comparison rows are covered or explicitly marked not measured; tests/build checks pass on the same build.
