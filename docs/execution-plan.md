# FocusLoop demo — engineering execution plan

> **DeepSeek orchestration × implementation agent × GitHub Issue/PR discipline**
>
> Closed loop: Repo → standards → Milestone → Issue → Branch → TDD → Commit → PR → independent
> review → fixes → tests → merge → release → cleanup.

---

## What the demo is

FocusLoop is a **local-first, cross-platform desktop learning-continuity agent** for people who find
attention and task initiation hard. It does not diagnose ADHD. It recognises the state of a learning
interaction and helps the learner recover continuity.

### The v0.1 golden path

1. Open the built-in demo course, or import material.
2. The system shows 3–5 micro learning tasks.
3. Start a Focus Session.
4. Save a Learning Checkpoint.
5. The extension or the Demo Event Simulator triggers one interruption.
6. The state engine enters `INTERRUPTED`.
7. The resume engine produces a Resume Card.
8. The learner clicks Continue.
9. Resume latency and intervention outcome are recorded.
10. The dashboard updates.

### Explicitly out of scope for v0.1

Medical diagnosis or severity scoring · always-on camera/eye-tracking/microphone · mobile apps ·
accounts · a central business server · Redis / PostgreSQL / NestJS · collaboration · reinforcement
learning · multi-agent orchestration.

---

## Technical baseline

```text
focusloop/
├─ apps/
│  ├─ desktop/          Electron + Angular
│  ├─ desktop-e2e/      Playwright golden path
│  └─ extension/        Chrome/Edge MV3 + TypeScript
├─ packages/
│  ├─ shared-types/
│  ├─ agent-core/
│  ├─ learning-state/
│  ├─ continuity/
│  ├─ intervention-policy/
│  ├─ material-parser/
│  ├─ persistence/
│  └─ llm-provider/
```

TypeScript · Electron · Angular · the Node.js runtime inside Electron · pnpm · Nx · SQLite ·
Vitest · Playwright · ESLint + Prettier · GitHub Actions · a Manifest V3 extension ·
provider adapter with a required mock provider.

**Local-first is an architectural constraint.** With no central server, the core demo must still
run.

---

## Process

Branch, commit, TDD, Definition of Done and review rules live in [CONTRIBUTING.md](../CONTRIBUTING.md)
and [`.claude/review-policy.md`](../.claude/review-policy.md). This plan records what v0.1 shipped;
it does not copy those rules a second time.

---

## Milestones

| Milestone | Theme                         | Outcome                                      |
| --------- | ----------------------------- | -------------------------------------------- |
| M0        | Repository & quality baseline | developable, testable, reviewable, mergeable |
| M1        | Desktop shell & persistence   | Electron + Angular + local storage           |
| M2        | Learning session core         | courses, micro tasks, focus session          |
| M3        | Learning continuity           | state, checkpoints, resume                   |
| M4        | Intervention & browser bridge | policy, outcomes, extension                  |
| M5        | Demo, release & cleanup       | E2E, installer, release, repository hygiene  |

Target release: `v0.1.0-demo`.

---

## Issues

### M0

| #   | Issue                            | Acceptance                                                                                                                             |
| --- | -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Bootstrap the Nx + pnpm monorepo | `pnpm install/lint/test/build` all pass, versions pinned, README runnable                                                              |
| 2   | Engineering standards            | `CONTRIBUTING.md`, `docs/testing.md`, `docs/architecture.md` define branch/commit/PR/TDD                                               |
| 3   | Issue & PR templates             | Issue: context/goal/non-goals/acceptance/test plan/dependencies. PR: closes/what/why/TDD evidence/tests/risk/screenshot/checklist      |
| 4   | CI quality gates                 | every PR runs `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build`                                                                 |
| 5   | Review policy                    | `.claude/review-policy.md` covers scope, TDD, Electron security, local-first, privacy, dependencies, error paths, races, coverage gaps |

### M1

| #   | Issue                    | Acceptance                                                                                                                         |
| --- | ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| 6   | Electron + Angular shell | `contextIsolation=true`, `nodeIntegration=false`, `sandbox=true`                                                                   |
| 7   | Typed IPC bridge         | only a whitelisted `window.focusloop` surface, every argument re-validated                                                         |
| 8   | SQLite persistence       | courses, materials, micro_tasks, learning_sessions, learning_events, checkpoints, interventions, outcomes; the UI never writes SQL |
| 9   | AI provider abstraction  | `AIProvider` interface, `MockAIProvider` first, real provider optional, no secrets in Git                                          |

### M2

| #   | Issue                        | Acceptance                                                                                      |
| --- | ---------------------------- | ----------------------------------------------------------------------------------------------- |
| 10  | Built-in demo course fixture | original material; 4 concepts, 5 micro tasks, 2 quizzes, 1 interruption fixture                 |
| 11  | Material import pipeline     | `.txt` / `.md`; PDF is a stretch goal                                                           |
| 12  | Micro-task generation        | `MaterialDocument` → `MicroTask[]`; mock mode deterministic                                     |
| 13  | Focus session workspace      | course, concept, goal, task, elapsed, progress, agent panel; Start / Complete / Need help / End |

### M3

| #   | Issue                       | Acceptance                                                                                                                                                                  |
| --- | --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 14  | Learning state domain model | the eight states; the first engine is pure rules, never an LLM                                                                                                              |
| 15  | Learning event model        | the twelve event types; every state change is event driven                                                                                                                  |
| 16  | Learning checkpoint         | the documented shape, persisted                                                                                                                                             |
| 17  | Interruption detection      | `TAB_LEFT` and `IDLE_STARTED` beyond configurable thresholds → `INTERRUPTED`                                                                                                |
| 18  | Resume engine               | checkpoint + recent events + session → `ResumeCard`                                                                                                                         |
| 19  | Resume card UI              | Continue / Dismiss, the check-in (the step's question, or a box whose words are recorded), and the resume timings; records shownAt, acceptedAt, dismissedAt, resume latency |

### M4

| #   | Issue                           | Acceptance                                                                                           |
| --- | ------------------------------- | ---------------------------------------------------------------------------------------------------- |
| 20  | Intervention policy v1          | the eight actions, rule-based, `NO_ACTION` is first-class                                            |
| 21  | Intervention outcome logging    | state, action, accepted, dismissed, taskCompleted, resumeLatency, quizOutcome                        |
| 22  | Demo event simulator            | distraction / return / confusion / overload / success; hidden in production                          |
| 23  | MV3 extension shell             | only active-tab change, dwell, leave-return — no page text, input, passwords, cookies or history     |
| 24  | Desktop–extension bridge        | loopback WebSocket on `127.0.0.1`, session token, schema validation, reconnect, duplicate protection |
| 25  | Extension events → state engine | browser event → normalised learning event → state engine → checkpoint/policy                         |

### M5

| #   | Issue                 | Acceptance                                                                                                                                                                                   |
| --- | --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 26  | Dashboard             | duration, task completion, interruption count, average resume latency, intervention outcomes                                                                                                 |
| 27  | Golden-path E2E       | launch → course → session → task → interruption → return → resume → continue → outcome → dashboard                                                                                           |
| 28  | Degraded mode         | no network, no API key, LLM timeout, extension disconnected — the core demo must not break                                                                                                   |
| 29  | Windows package       | `FocusLoop-Setup-x64.exe` and `FocusLoop-Setup-arm64.exe`, installable with no Node or pnpm                                                                                                  |
| 30  | Repository cleanup    | remove prompt dumps, scratch docs, debug logs, temporary screenshots, unused dependencies, commented-out code, console.log, temporary AI instruction files; resolve or file every TODO/FIXME |
| 31  | Documentation polish  | README: what / demo / architecture / install / development / privacy / roadmap / licence                                                                                                     |
| 32  | Release `v0.1.0-demo` | `FocusLoop-Setup-{x64,arm64}.exe`, `FocusLoop-Setup-{arm64,x64}.dmg`, `focusloop-extension.zip`, `SHA256SUMS.txt`                                                                            |

Cleanup scans for `Generated by Claude`, `Generated by AI`, `As an AI`, `AI-generated`,
`placeholder`, `lorem ipsum` — and removes only temporary AI scaffolding. It never removes
third-party licences, required attribution, real contribution history, and never rewrites Git
history to fake provenance.

---

## The five screens

1. **Home** — continue learning, courses, recent session, import.
2. **Course** — concepts, micro tasks, start session.
3. **Focus workspace** — goal, task, material, agent, progress.
4. **Resume card** — last context, completed, friction, next action, continue.
5. **Dashboard** — duration, tasks, interruptions, resume latency, outcomes.

---

## Demo script

```text
00:00  Launch FocusLoop
00:15  Open "Red-black trees: the basics"
00:30  Show the micro tasks
00:45  Start Focus Session
01:10  Complete the first task
01:30  Trigger distraction
01:45  FocusLoop does not nag
02:00  The learner returns
02:05  The Resume Card appears
02:15  Where you were / what you finished / what is open / next step
02:35  Continue
02:45  Back on the micro task
03:05  Complete it
03:15  Dashboard: interruption, resume latency, outcome
```

---

## Release checklist

**Code** — main CI green · no known blocking bug · no secrets · debug off by default · the mock
provider demonstrates everything · the app does not crash when the extension disconnects.

**Product** — clean install works · golden path works · resume card is stable · sample data is
original · the privacy boundary is visible in the interface.

**Repository** — README / LICENSE / CHANGELOG · third-party licences preserved · no prompt dumps ·
no scratch docs · no debug logs · no AI boilerplate · no unexplained TODO/FIXME.

**Release** — tag `v0.1.0-demo` · Windows installer · extension zip · checksum · release notes ·
known limitations.

---

## How success is judged

Only four things matter:

1. The desktop client behaves like real software.
2. The learning state is a real domain model, not a prompt wrapper.
3. An interruption can be resumed to the learner's _cognitive_ position.
4. The Git history clearly shows the issue → branch → TDD → PR → review → merge → release process.

Everything else is second priority.
