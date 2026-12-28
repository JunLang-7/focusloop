# Adaptive-task drafts and confirmed session adjustments

Tracking: [#149](https://github.com/nianpingy-cpu/focusloop/issues/149), part of
[#89](https://github.com/nianpingy-cpu/focusloop/issues/89) and
[#308](https://github.com/nianpingy-cpu/focusloop/pull/308).

## What exists

- `packages/shared-types/src/adaptive-task.ts`: a closed `SHRINK_TASK` draft, named bounds and
  `isAdaptiveTaskDraft(unknown)` shape validation.
- `packages/agent-core/src/adaptive-task.ts`: deterministic `buildShrinkDraft(context)` and
  `matchesShrinkContext(draft, context)` for checking provenance against supplied context.
- `packages/agent-core/src/adaptive-apply.ts`: `applyAdaptiveTaskDraft(input)` applies one confirmed
  draft to the session's task list. It refuses another session, a non-current or missing task, a
  moved fingerprint, or a source estimate that no longer matches; a replay is a noop, and a task
  already at or below the proposal is never lengthened.
- Package entry points export the contract and pure functions. None of these modules depends on a
  provider, store, clock, renderer or network.

A draft identifies the source session/task/concept, records the original estimate, contains one
bounded focus with its evidence source, proposes a shorter estimate, and fixes
`requiresConfirmation` to `true`. There is no execution callback, authorization token or
"confirmed" status in the draft. All fields are JSON data.

## Offline selection

The builder consumes an existing `AgentContext`, not a course, database or unbounded document.
It inspects at most six concept key points in order and copies the first suitable point with its
index. If none qualifies, it extracts the first punctuation-terminated material sentence from the
bounded excerpt. Chinese terminators need no following space; an ASCII decimal point does not
terminate a sentence. This is a lexical extraction, **not** a semantic model-generated summary.

The copied focus must be nonempty and at most 600 Unicode code points. It is never silently
clipped, and cannot merely repeat the current task title/instructions with a shorter timer.
A complete first sentence may be used even if the remainder of the excerpt was truncated;
an incomplete first sentence is unavailable. Task instructions, checkpoints, events, material
identifiers and extra context fields are not copied into the draft.

The preferred estimate is two minutes, or one minute when two would not be a strict reduction.
Source estimates must be finite and positive; tasks already at or below one minute are unavailable.
Only read/practice tasks are eligible: shrinking a scored quiz into prose would change assessment
semantics. All draft estimates are 1–5 minutes and strictly shorter than the source estimate.

Unavailable cases return closed reason codes, not learner-facing English prose or invented content:
`missing-context`, `missing-task`, `missing-concept`, `unsupported-task-kind`, `invalid-estimate`,
`already-small`, `no-grounded-focus`.

## Validation is not authorization

`isAdaptiveTaskDraft` checks exact fields, bounded text/ids, numeric relationships, the confirmation
marker and focus provenance shape. It rejects unexpected fields, accessors, symbols and non-data
records. It **cannot** prove that a claimed quote actually came from material or authorize a write.

`matchesShrinkContext` additionally checks identifiers, the original estimate and the exact focus
against the supplied context. It is still **not** an execution gate: callers can supply an old
context, and it does not check the current session's lifecycle, source-task revision, proposal TTL,
permissions or user consent. Model-produced drafts must not become trusted just by passing either
function.

`applyAdaptiveTaskDraft` is the first consumer that turns a confirmed draft into a session-scoped
task list, but it is not persistence and not consent: it trusts the caller's session, current task
and fingerprints, and returns the list for the caller to store.

Two things it deliberately does not pin, so a caller does not read more into `true` than it says: it
does not compare the draft's proposed `estimatedMinutes` (any value inside the contract's bounds and
strictly shorter than the source passes, whether or not the builder would have chosen it), and it
accepts any focus that is genuinely grounded in the supplied context rather than only the one
`buildShrinkDraft` would pick. Use the builder's own output when that precision matters; both
properties are pinned by a test so a change to either has to be deliberate.

## Desktop confirmation and recovery

On the focus screen, choose **Preview a smaller step** to see the source excerpt and time change.
**Keep current step** dismisses the preview without a database write. **Use smaller step** sends
the displayed draft to the main process. The engine compares it with its in-memory preview and
rechecks the live session, task and learning context before applying it. If the task changed,
request a fresh preview. Closing the app discards unconfirmed previews.

Migration 0011 adds local SQLite table `session_shrinks`. Each confirmed record includes the
draft (including the focus excerpt), session id and fingerprint. Reading the active course reapplies
matching adjustments in order, including after offline restart. The original course stays intact
and new sessions use the original tasks. Deleting the session cascades to its adjustments.
No provider credentials or model calls are needed. See `apps/desktop-e2e/tests/shrink.spec.ts`.

## Next slices

Split, modality change, plan reorder and targeted practice need their own validation and tests.

Each slice closes only its sub-issue. The AG2 rescue slices now apply a confirmed draft for
`MICRO_START` and `SIMPLIFY` (#171, #172): the engine proposes the rewrite through the confirmation
envelope and serves it out of that proposal on every read, so the course is never written. That is
narrower than `applyAdaptiveTaskDraft` above — there is no persisted rewritten plan, no fingerprint
binding and no restore step, because there is nothing to restore. Do not close #89 until
modality change, plan reorder and adaptive-practice persistence are implemented and verified.

## Verification

```sh
pnpm --filter @focusloop/shared-types test
pnpm --filter @focusloop/agent-core test
pnpm test
pnpm typecheck
pnpm lint
pnpm build
pnpm e2e
```

New suites cover JSON round-trips, malformed/adversarial drafts, mandatory confirmation, strict
budget reduction, grounding, Chinese/decimal boundaries, Unicode bounds, no mutation, private
field projection, and the apply gate's session, task, fingerprint and source checks. What compiles those specs is #140, not this slice: every `tsconfig.lib.json`
excludes `src/**/*.spec.ts` and ESLint here is not type-aware, so on a base branch without #140 a type
error in these files is reported by neither `pnpm typecheck` nor `pnpm lint`. With #140 in the base
branch, `pnpm verify:spec-types` covers them like every other project's.

The AG2 rewrite behaviour is additionally held by
`packages/agent-evals/src/scenarios/ag2/rewrite.json` (eight cases), which drives the production
`buildTaskRewrite` and reads the task back through `applyTaskRewrite` — the card's wording can stay
green while the task never changes, and that is what happened when the two actions were text only. The
hint/example quotes are held the same way by `scenarios/ag2/hint-grounding.json` (eight cases).
