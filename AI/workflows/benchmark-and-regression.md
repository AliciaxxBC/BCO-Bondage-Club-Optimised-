# Workflow — Benchmark and Regression

Goal: produce trustworthy before/after evidence and catch regressions outside the primary fix.

## 1. Choose the right measurement level

| Level | Tool | What it shows | Limit |
| --- | --- | --- | --- |
| Synthetic Node | `node scripts/benchmark-v15.mjs` | Validation, sort, cache, selection and scheduler costs on deterministic data | Not game rendering or interaction |
| Integration simulation | `npx vitest run tests/integration` | Correct call order, cache/compat/lifecycle behaviour in JSDOM | Not live game timing |
| Headless browser proxy | `npm run benchmark:browser` | Layout proxy for chat log workloads | No BCO script time, no game |
| JSDOM benchmark | `node --expose-gc scripts/benchmark.mjs` | Chat/render/runtime/memory workloads | JSDOM is not a browser layout engine |
| Live R135 headless page | `node scripts/benchmark-live-v15.mjs` | Real R135 functions on real page, not logged in, seeded synthetic player, fresh profile | Not logged-in gameplay, not real addons, not user hardware |
| Live logged-in gameplay | manual | Real experience | Only claim if actually observed |

Always state which level produced each number.

## 2. Preserve the baseline

- Use the verified previous artifact (`git show <commit>:dist/bco.user.js`) or `BCO_V14_ARTIFACT`.
- Never compare against a dirty working tree or an unverified build. Record artifact hashes/sizes for both variants.
- If remote/main changed, inspect first; do not assume it equals the local baseline.

## 3. Run the v1.5 live harness

Default command after the final build:

```bash
node scripts/build.mjs
node scripts/benchmark-live-v15.mjs
```

Key env options: `BCO_V14_ARTIFACT` / `BCO_V14_GIT_REF`, `BCO_V15_ARTIFACT`, `BCO_V15_LIVE_OUT`, `BCO_V15_APPLY_SAMPLES`, `BCO_V15_WARM_WAIT_MS`, `BCO_V15_SKIP_WARMING_PROBE=1`, `BCO_V15_SIMULATE_INPUT=0`. See `benchmarks/methodology.md`.

Check that it:
- compares the real R135 Appearance equip sequence and dialog item-grid/apply sequence;
- runs cold/warming-active and settled scenarios with enough samples (default 12);
- verifies call results and cache/sort output equality;
- reports warm-up task slices, deferrals, max/avg task ms and selected/warmed/loaded counts;
- records cache estimates, heap snapshots separately, long-task counts and rAF proxies;
- writes raw JSON to `benchmarks/v1.5-live-raw.json`;
- does not start warming during the interaction-quiet window.

Replace `benchmarks/v1.5-live-results.md` with the final run (no DRAFT warning), including artifact hash, environment, sample counts, medians and spread. Keep the warming probe or state honestly why it was skipped.

## 4. Regression checklist (v1.4 → candidate)

| Area | Acceptance |
| --- | --- |
| Tying menu open | No regression |
| Item selection | Faster or unchanged |
| Item equip/apply | Primary improvement target |
| Character refresh | No regression |
| Appearance cache | Useful hit/miss; fresh outputs equal base |
| Inventory sorting | No regression; equal order |
| First / repeat menu open | Preserve v1.3/v1.4 gains |
| Warm-up overhead | Lower overhead, useful benefit kept |
| CPU task duration | No user-perceptible jank; bounded slices |
| Memory | Bounded and stable; no leak/pressure events |
| Queue | Ordering, rate limit and no duplicate sends unchanged |
| Long session | No progressive slowdown (accelerated memory tests) |

Run `npx vitest run tests/memory` for long-session/cleanup checks; run `npm run check` for the full build/test/dist gate.

## 5. Report honestly

- Report n, median, spread/min/max and environment. Avoid single-sample claims.
- If a result is neutral or worse, say so and explain what is required game work versus BCO cost.
- Never call synthetic/JSDOM/headless numbers live gameplay. Never invent an overall speed percentage.
- Keep historical benchmark reports; do not overwrite v1.3/v1.4 reports with newer artifact data.

## Completion criteria

- Final build is benchmarked against the verified baseline artifact in the same run.
- Results are written to the versioned reports with artifact hash/version, n, median, spread, environment and evidence level; no DRAFT marker remains.
- Required comparison rows are covered or explicitly marked not measured; tests/build checks pass on the same build.
