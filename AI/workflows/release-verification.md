# Workflow — Release Verification

Goal: ship a consistent, verified version without losing work or claiming unverified results.

## 1. Pre-flight

- `git branch --show-current` is `main` (or the agreed release branch).
- `git status --short` inspected; unrelated or user changes are preserved. Never reset, clean or discard.
- `git fetch origin`; inspect `git log --oneline HEAD..origin/main` and `origin/main..HEAD`. If remote moved, reconcile safely; never force-push.
- Confirm version is the intended next version and has not already been released on remote.
- Confirm the project tree contains one production implementation only: no reference copies inside the repository, no scratch builds, no temp benchmark profiles/logs. Reference copies outside the repository are preserved.

## 2. Version and docs consistency

Update together:
- `src/shared/constants.js` (`BCO_VERSION`),
- `package.json` and `package-lock.json`,
- `AI/CURRENT-STATE.md` (version, artifact size/hash, test counts, benchmark summary, commit reference),
- `PROGRESS.md`, `README.md`, `QUICKSTART.md`, `ARCHITECTURE-MAP.md`, `docs/INTEGRATION-CONTRACT.md`, current contract (`docs/V18-CONTRACT.md`; earlier contracts are historical),
- affected `AI/` maps, workflows/skills if rules changed,
- `benchmarks/` final reports and `benchmarks/methodology.md`.

Do not copy detailed facts into several files; link to the single source.

## 3. Build and checks

```bash
node scripts/build.mjs
npm run check            # build + full Vitest + verify-dist
node scripts/verify-dist.mjs
node scripts/check-ai-infra.js
```

Confirm:
- build output is generated from source (never hand-edit `dist/bco.user.js`);
- generated userscript has correct metadata (`@version`, update/download URLs, matches, startup code);
- all modules/hooks load; tests pass; distribution checks pass;
- versions agree in constants, package files, artifact header and docs.

## 4. Benchmarks on the final build

Run the two live R135 harnesses on the final build and record exact commands, variant hashes and artifact sizes (headless R135, not logged in):

1. Focused helper/menu harness `scripts/benchmark-live-v17.mjs` with plain, FAST A v1.0.0 (`git:11d6b64`), FAST B v1.3.0 (`git:d3ad7eb`), v1.7.1 (saved reconstructed bundle) and candidate, `BCO_V17_EXTRA=1`, three runs (`benchmarks/v1.8-v17-raw-1.json` through `-3`), rotated variant order.
2. Chat/action harness `scripts/benchmark-live-v161.mjs` with the same five variants, three runs (`benchmarks/v1.8-v161-raw-1.json` through `-3`), rotated variant order.
3. Proxies as needed: `npm run benchmark:browser`, `node --expose-gc scripts/benchmark.mjs`.
4. `node scripts/check-ai-infra.js`.

Write new versioned result reports (`benchmarks/v1.8-live-results.md`, `benchmarks/v1.8-regression-results.md`); never replace historical reports. Older scripts remain for their original versions only; deleted v1.4/v1.5 generator scripts must not be referenced. Never report synthetic/headless results as logged-in gameplay.

## 5. Audit and final diff

- Run one independent read-only audit after integration (see `independent-review.md`).
- Fix valid findings; re-run affected tests/checks/benchmarks; update docs if behaviour/stats changed.
- Inspect `git status` and `git diff` (plus full new files) for temp files, secrets, debug leftovers, hand-edited dist, stale docs, version drift, reference copies.

## 6. Commit, push, verify remote

1. Stage source, tests, docs, benchmark reports/raw data and generated `dist/bco.user.js` together. Do not commit ignored temp files (`.freebuff/`).
2. Commit with a descriptive message. Include co-author footer only if required by the project instructions.
3. Push `origin main` only after checks pass. Never force-push.
4. Verify:
   - `git rev-parse HEAD` equals `git ls-remote origin refs/heads/main` (or fetch and compare);
   - `node scripts/verify-dist.mjs --remote` confirms remote artifact bytes/hash/version;
   - the raw URL responds with the new version metadata.
5. Update `AI/TASK-HANDOFF.md` (clear checkpoint), `AI/CURRENT-STATE.md` and `PROGRESS.md` if needed before the release commit (avoid impossible self-hash references: record the last verified baseline and let the release commit SHA be reported in the final handoff and `git log -1`).

## 7. Final report

Include: root cause, what changed, measured comparison (with sample counts/spread/environment/evidence level), compatibility matrix, swarm/audit outcome, exact verification commands and results, release version/commit/remote verification/raw URL. List remaining risks and everything that was **NOT TESTED**.

## Completion criteria

- `npm run check`, `node scripts/check-ai-infra.js` and final benchmarks pass on the committed artifact; remote SHA matches local HEAD and `node scripts/verify-dist.mjs --remote` confirms matching bytes/version.
- `AI/CURRENT-STATE.md`, `PROGRESS.md`, `AI/TASK-HANDOFF.md` and benchmark reports match the released version/artifact; the final report is delivered with honest evidence levels and remaining risks.
