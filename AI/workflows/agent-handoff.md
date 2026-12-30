# Workflow — Agent Handoff

Goal: let another agent or a later session continue safely without repeating work or trusting stale summaries.

## 1. When to write a checkpoint

- Multi-step tasks with more than one phase, several files or parallel agents.
- Before a context limit, interruption, agent replacement or blocker.
- At major milestones (investigation done, implementation done, integration done, release).

Keep [`../TASK-HANDOFF.md`](../TASK-HANDOFF.md) to about 60 lines or fewer. Replace the current checkpoint; do not append history. Clear it when the task is complete. Put detailed history in [`../../PROGRESS.md`](../../PROGRESS.md).

## 2. What to record

Use the template in `AI/TASK-HANDOFF.md`. Be concrete:

- **Objective:** request, scope, out-of-scope.
- **Status:** in progress / blocked / awaiting review / ready to merge / complete.
- **Work completed:** exact files and evidence (test/command results).
- **Files changed:** created/modified, uncommitted state, ownership boundaries.
- **Discoveries:** source facts (R135 file/line), constraints, stale-doc corrections.
- **Decisions:** choices and why; link to `AI/DECISIONS/README.md` for durable ones.
- **Outstanding tasks:** ordered list; owner if delegated.
- **Blockers:** failed commands, missing access, open questions.
- **Next action:** single best next step.
- **Verification:** commands run, results; what is **NOT TESTED**.
- **Evidence level:** source inspection / static analysis / tests / build / live runtime.

## 3. Giving work to a specialist

Include: owned files, files that must not be touched, shared contracts/constants, baseline artifact/commit, required deliverable format and required tests. The lead owns shared interfaces (`src/core/`, `src/entry/`, `src/shared/constants.js`, docs, dist, release).

- One owner per file. Never assign the same file to two workers.
- Workers report exact changes, test results, measurements and needed shared changes. They do not commit, push or edit lead files.
- Integrate and review all worker output before building the release candidate.

## 4. Resuming work

1. Read [`../../AGENTS.md`](../../AGENTS.md), [`../CURRENT-STATE.md`](../CURRENT-STATE.md), this checkpoint file and the relevant workflow/skills.
2. Run `git branch --show-current`, `git status --short`, `git log --oneline -5`, `git remote -v`. Do not assume the tree matches the checkpoint.
3. Re-read source named in the checkpoint. Verify or correct facts; source wins.
4. Do not redo completed work unless the tree contradicts it.
5. Continue from "Next action"; update the checkpoint at the next milestone.
6. When done, clear the checkpoint and update `AI/CURRENT-STATE.md`, `PROGRESS.md` and affected docs/maps.

## 5. Preventing stale knowledge

- Live facts (version, commit, counts, hashes, benchmark summary) belong only in `AI/CURRENT-STATE.md`.
- Architecture, ownership, hooks and rules belong in `AI/` maps and `AGENTS.md` (links, no duplicated details).
- Historical detail belongs in `PROGRESS.md` and `benchmarks/`.
- If docs conflict with source, fix the docs or the source reference in the same change.

## Completion criteria

- Another agent can resume from the checkpoint plus Git state without guessing.
- Owned files and unverified areas are explicit; no work is silently lost.
