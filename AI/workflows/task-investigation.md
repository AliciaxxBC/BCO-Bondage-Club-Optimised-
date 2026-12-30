# Workflow — Task Investigation

Goal: understand the real problem, constraints and smallest safe change before editing. Read only what the task needs.

## 1. Orient

1. Read [`../../AGENTS.md`](../../AGENTS.md), [`../CURRENT-STATE.md`](../CURRENT-STATE.md) and [`../TASK-HANDOFF.md`](../TASK-HANDOFF.md).
2. Record Git state: `git branch --show-current`, `git status --short`, `git log --oneline -5`, `git remote -v`. Note existing uncommitted work; never discard it.
3. Check the remote baseline when the task is a release or comparison: `git fetch origin`, compare `HEAD` with `origin/main`. Never reset or force-push.

## 2. Read the right maps and skills

- [`../ARCHITECTURE.md`](../ARCHITECTURE.md) for module wiring and ownership.
- [`../OPTIMISATION-MAP.md`](../OPTIMISATION-MAP.md) for existing optimisations and invalidations.
- [`../HOOK-COMPATIBILITY.md`](../HOOK-COMPATIBILITY.md) for SDK and addon rules.
- [`../KNOWN-PITFALLS.md`](../KNOWN-PITFALLS.md) before touching hooks, caches or menus.
- Load only relevant skills from `.agents/skills/<name>/SKILL.md`; do not load every skill.

## 3. Locate and verify in source

1. For Bondage Club behaviour, read actual R135 source from the local cache (`.freebuff/r135-src/` during a cycle) or the upstream R135 script. Record exact file, function and line references.
2. Use `code_search` and `glob` for symbols, hook targets, error strings and tests. Read narrow ranges with `read_files`.
3. Follow the real call chain: entry/UI event → game function → BCO hook → base call → follow-up refresh/rebuild → cleanup.
4. Confirm live facts in source, not old docs: hook policies in `src/core/hooks.js`, limits in `src/shared/constants.js`, exports in module `index.js` files, tests under `tests/`.
5. Separate what is known from what is assumed. If upstream source is unavailable and guessing is unsafe, ask the user.

## 4. Define the smallest safe change

- Name the owner files and the layer where the fix belongs. Do not patch a symptom in a deeper/shallower layer.
- Reuse existing services: cache manager, compatibility gate, simulator. The warm-up scheduler is optional disabled source in production since v1.5.1; do not wire it into production without live evidence and a `MustDraw` redraw mitigation.
- List invariants that must not change: call order, return values, base errors, validation, visual output, protocol, addon hooks.
- Define shared contracts before parallel work. The lead owns `src/core/`, `src/entry/`, `src/shared/constants.js`, docs, versioning and release.
- Write the evidence level required: source inspection, unit tests, integration simulation, benchmark/live check, or audit.

## 5. Risk-based verification plan

| Risk | Examples | Minimum verification |
| --- | --- | --- |
| Low | comments, docs, skill text, small test updates | `node scripts/check-ai-infra.js` for AI docs; focused syntax or test |
| Medium | one module hook/cache/controller | focused Vitest files; simulator integration if interaction changes |
| High | compat gate, core wiring, menu fast paths, version/release, optional disabled warm-up source | focused tests, full `npm run check`, relevant benchmarks, independent audit |

## 6. Start the checkpoint

For multi-step or multi-agent work, create a short checkpoint in [`../TASK-HANDOFF.md`](../TASK-HANDOFF.md). State the plan in one or two sentences. Then use [`performance-investigation.md`](performance-investigation.md), [`bug-investigation.md`](bug-investigation.md) or [`performance-implementation.md`](performance-implementation.md).

## Completion criteria

- Exact files, functions, interfaces, invariants, tests and risks are written down.
- The evidence for the problem is verified in source or a reproducible observation.
- No edits happen before Git state, ownership and required behaviour are clear.
