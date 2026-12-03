# Training pathways Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans. Steps use checkbox syntax.

**Goal:** Position-based automatic probation and progression training, with a readiness verdict and a recorded management decision.
**Architecture:** Extend `TrainingRule`/`TrainingAssignment`, add `ReadinessReview`; the existing 30-minute sweep in `learning.service.ts` assigns by stage and refreshes readiness. A new `readiness.service.ts` owns verdicts and decisions.
**Tech Stack:** NestJS 10, Prisma 5, jest (unit + e2e), React back office.
**Spec:** `docs/superpowers/specs/2026-12-03-training-pathways-design.md`

## Global Constraints
- Probation end = hire date + `probationMonths`; probation due dates never exceed it.
- Existing rules become stage `ALL` and behave as today.
- Decisions: HR/OWNER company-wide only; override or decline needs a reason; audited. No automatic status/position change.
- New policies/limits: none. Schema change via migration folder (`migrate diff --script`, then `migrate deploy`).

## Review Focus
- Employee with probationMonths 0: no probation rules assigned, no readiness row.
- Rule with no items passed yet and employee with zero requirements: never READY (nothing to prove).
- Re-running the sweep never duplicates assignments, reviews or notifications.
- A retired rule stops assigning but existing assignments still count.
- Decline/override without a reason is rejected; a branch manager cannot decide.

## Task 1: schema, rule fields, per-rule pass score
**Files:** `prisma/schema.prisma`, new migration, `learning.service.ts` (`saveRule`, `assign`, `submit`), `operations.controller.ts` (`RuleDto`).
**Produces:** `TrainingRule.stage 'PROBATION'|'PROGRESSION'|'ALL'` (default `ALL`), `passScore Int?`, `targetPositionId String?`; `TrainingAssignment.ruleId String?`, `stage String?`, `requiredScore Int?`; model `ReadinessReview {id, tenantId, employeeId, stage, targetPositionId?, required Int, met Int, state 'PENDING'|'READY'|'DECIDED', decision?, decidedBy?, decidedAt?, reason?, notifiedReady Boolean, notifiedDue Boolean, createdAt, updatedAt}` unique on tenant+employee+stage+targetPositionId; rule unique becomes tenant+position+item+stage.
- [ ] Failing e2e (m9b): rule with `stage:'PROGRESSION'` and no `targetPositionId` is 400; an assignment created from a rule with `passScore: 90` fails a 80% exam and passes a 100% one.
- [ ] Implement schema, migration, DTO, `assign(..., source, opts?: {ruleId, stage, requiredScore})`, `submit` uses `a.requiredScore ?? item.passScore`.
- [ ] Run e2e m9b green; commit.

## Task 2: stage-aware assignment
**Files:** new `training-stage.ts` (+ `training-stage.spec.ts`), `learning.service.ts` (`applyRules`).
**Produces:** `probationEnd(hireDate: Date, months: number): Date`; `dueFor(stage, rule: {dueDays: number|null}, emp: {hireDate; probationMonths}, now: Date): Date` (PROBATION: hire+dueDays capped at probation end, null = probation end; else now+dueDays); `inProbation(emp, now): boolean`.
- [ ] Unit tests: cap at probation end; null dueDays = end; months 0 means `inProbation` false.
- [ ] Implement; `applyRules` picks employees by stage (PROBATION: inProbation; PROGRESSION: not inProbation and position match; ALL: as before), passes rule info to `assign`.
- [ ] e2e: new hire gets probation rule items due on/before probation end, tenured employee gets progression items only, second sweep adds none.
- [ ] Commit.

## Task 3: readiness service and decisions
**Files:** new `readiness.service.ts` (+ register in `operations.module.ts`), `operations.controller.ts`, `learning.service.ts` cron calls `readiness.refresh()`.
**Produces:** `refresh(): Promise<void>`; `list(user, stage?): ReadinessReview[]` with outstanding items; `decide(id, {decision: 'APPROVED'|'DECLINED', reason?}, user)`. Routes: `GET /ops/readiness?stage=`, `POST /ops/readiness/:id/decide`.
- [ ] e2e: all stage assignments PASSED -> READY, notification to HR once; one failed -> PENDING; approve while PENDING without reason 400, with reason stores `decision OVERRIDDEN`; decline without reason 400; branch manager 403; zero requirements never READY; refresh twice makes one review/one notification.
- [ ] Implement (due-soon notice at 14 days before probation end, once). Audit `readiness.decided`.
- [ ] Commit.

## Task 4: back office UI
**Files:** `frontend/src/pages/Training.tsx`.
- [ ] Auto rules form: Stage select, Pass score, Target position (progression only), Due days (blank = probation end for probation). Table shows stage.
- [ ] New "Readiness" tab: per employee card with `met/required`, outstanding items, Approve / Decline / Override-with-reason buttons (HR/OWNER only).
- [ ] `npm run build` in frontend passes; update `docs/INTEGRATIONS.md`-style note in README Status if needed; commit.

## Self-review
Spec coverage: stage/rules/pass score (T1), deadlines and who gets what (T2), verdict, notifications, decisions, audit (T3), UI (T4). Non-goals untouched.
