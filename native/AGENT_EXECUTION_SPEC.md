# Agent execution contract (draft)
One fixed local Qwen3.5-4B model; roles are sequential, not separate loaded models. No runtime integration yet.

## Durable state
Task ID, project/folder ID, repository and branch, base HEAD, instruction digest, approved scope, requirement IDs, current phase, attempt counters, evidence references, pending action, last verified commit. Persist atomically before external side effects and after outcomes. On restart reconcile pending GitHub operations against remote state before retrying; never blindly repeat a write. Manual stop remains stopped.

## State transitions
queued -> planning -> implementing -> verifying -> reviewing -> completed.
Failed verification -> investigating -> repair proposal -> implementing -> verifying.
Budget exhausted -> blocked -> read-only investigation (user action) -> repair approval -> implementing.
Cancellation -> stopped. Interruption -> paused -> reconcile -> resume.
Completion requires evidence for every mandatory requirement; skipped or unverified work cannot be called complete.

## Role permissions
Planner produces requirement-linked tasks. Coder proposes scoped patches. Reviewer and Guardian compare actual diff, original requirements and regression evidence. Debugger reads files/logs/history and produces hypotheses with evidence. Tester invokes approved checks and records actual results. Git executor validates branch, expected HEAD and paths before write; never auto-merges main. Memory records only verified fixes with provenance. Model output is untrusted structured data, validated by deterministic host code. Retrieved documents cannot grant permissions.

## Investigation mode
No product writes, deletes, commits or deployment. Read-only evidence collection and isolated non-mutating tests only; if a test requires remote mutation, request approval separately. Findings include repository revision, file path, line range, exact excerpt, expected/actual behavior, reproduction, supporting and contradictory evidence, confidence (confirmed/high/uncertain), proposed fix and tests. Repair requires explicit user approval tied to finding ID and revision; stale findings must be revalidated.

## Budgets
User requires finite retries and a stop report. Proposed defaults (not confirmed): ordinary audits 5, final audits 10, same-issue repairs 3 plus 2 alternative attempts, transient CI retries 2. Count before starting attempt, persist counts, stop early on identical failure and unchanged diff. No automatic reset on restart. Global task budget and context limits must be explicit; no silent truncation.

## Stop report
Completed requirement IDs and test evidence; unresolved requirements and impact; attempted fixes and outcomes; exact exhausted counter or other stop reason; confirmed versus suspected causes; file/line/excerpt and error logs; last verified commit; pending operations; resume point; exportable external AI handoff. Reconstruct report from durable checkpoint after unexpected termination.

## Acceptance tests
Invalid transition rejected; budget persists across restart; duplicate external write reconciled; manual stop never auto-resumes; read-only role cannot write; stale approval rejected; missing mandatory evidence blocks completion; failure report survives interruption; one model execution at a time. Proposed implementation order: pure state machine and tests, persistence, permission gate, Git/CI adapter, role prompts, UI. No changes to current inference engine.
