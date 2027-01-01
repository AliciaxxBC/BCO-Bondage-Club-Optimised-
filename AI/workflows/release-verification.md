# Workflow — Release Verification

Goal: ship a consistent, verified version without losing work or claiming unverified results.

## 1. Pre-flight

- `git branch --show-current` is `main` (or the agreed release branch).
- `git status --short` inspected; unrelated or user changes are preserved. Never reset, clean or discard.
- `git fetch origin`; inspect `git log --oneline HEAD..origin/main` and `origin/main..HEAD`. If remote moved, reconcile safely; never force-push.
- Confirm version is the intended next version and has not already been released on remote.

## 2. Version and docs consistency

Update together:
- `src/shared/constants.js` (`BCO_VERSION`),
- `package.json` and `package-lock.json`,
- `AI/CURRENT-STATE.md` (version, artifact size/hash, test counts, benchmark summary, commit reference),
- `PROGRESS.md`, `README.md`, `QUICKSTART.md`, `ARCHITECTURE-MAP.md`, `docs/INTEGRATION-CONTRACT.md`, current contract (`docs/V17-CONTRACT.md`; earlier contracts are historical),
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

Run in a sensible order and record the exact commands and artifact hash:
1. `npm run benchmark:browser`
2. `node --expose-gc scripts/benchmark.mjs`
3. `node scripts/benchmark-v15.mjs`
4. For v1.7.0: `BCO_V17_VARIANTS='plain=none;v1.6.1=git:f75b40f;candidate=file:dist/bco.user.js' BCO_V17_SAMPLES=12 BCO_V17_FRAMES=120 BCO_V17_OUT=benchmarks/v1.7-live-raw.json node scripts/benchmark-live-v17.mjs` (headless R135 other-player/helper cache, not logged in). Use the verified previous-release ref/output for later versions; v1.5/v1.6 scripts and reports remain historical. Write a new versioned results report; never replace historical reports.
5. `node scripts/check-ai-infra.js`

Never report synthetic/headless results as logged-in gameplay. Keep historical reports intact.

## 5. Audit and final diff

- Run one independent read-only audit after integration (see `independent-review.md`).
- Fix valid findings; re-run affected tests/checks/benchmarks; update docs if behaviour/stats changed.
- Inspect `git status` and `git diff` (plus full new files) for temp files, secrets, debug leftovers, hand-edited dist, stale docs, version drift.

## 6. Commit, push, verify remote

1. Stage source, tests, docs, benchmark reports and generated `dist/bco.user.js` together. Do not commit ignored temp files (`.freebuff/`).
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
