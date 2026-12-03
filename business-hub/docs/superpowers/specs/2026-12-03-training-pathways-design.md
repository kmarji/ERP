# Training pathways: automatic probation and progression training (design)

Status: approved and implemented. Date: 2026-12-03.

## Intent
Managers should not assign training by hand. A position defines (a) the mandatory training and exams every new hire must pass during probation, and (b) a pathway of training an existing employee must pass to become eligible for a named next position (e.g. Barista -> Shift Leader). Both draw from the one training library but have their own assignment rules, deadlines and pass scores. ALFRED reports who is ready; management makes the final call and may override.

## Goals
- Rules carry a stage (probation or progression), their own due days and pass score, and for progression a target position.
- Training is assigned automatically; probation deadlines count from the hire date and never run past the probation end.
- A readiness verdict per employee: all mandatory items passed = ready; otherwise "N of M met" with what is outstanding.
- A management decision is recorded (approve, decline, or override with a reason) and audited.

## Non-goals
- No automatic change of employee status or position. A promotion is still made in People after management approves.
- Manager ratings (Evaluations) are shown beside the verdict but do not gate it.
- No ordered levels or prerequisites inside a pathway. A chain (Barista -> Shift Leader -> Supervisor) is built by giving each position its own progression rules.
- No chat tool for ALFRED in this version (later: a `training_readiness` report tool).

## Anti-goals
The system must never fail a probation or promote someone by itself. "Ready" is advice.

## Approaches
A. Extend the existing training rule and add one readiness record (chosen). Smallest change, reuses the assignment, exam and 30-minute sweep already in `learning.service.ts`.
B. A separate named, versioned "pathway" entity with steps. More flexible (ordering, levels) but a new model, new screens and a migration of existing rules, for flexibility no one has asked for.
C. Compute readiness on the fly with no stored decision. Cannot record who decided or why, so it fails the override and audit requirement.

## Design (approach A)
Calls marked (call) are mine, not the owner's.

**Rule** (`TrainingRule`): add `stage` PROBATION | PROGRESSION | ALL, `passScore?`, `targetPositionId?` (progression only). Existing rules become stage ALL and keep today's behaviour (call), shown as "Everyone (legacy)". Unique key becomes tenant + position + item + stage.

**Assignment** (`TrainingAssignment`): add `ruleId?`, `stage?`, `requiredScore?` (snapshot of the rule's pass score, else the library item's). The exam pass check uses `requiredScore ?? item.passScore`.

**Who gets what** (sweep, same cron):
- PROBATION rules: employees with today < probation end (hire date + probation months). Due = hire date + dueDays, capped at probation end; blank dueDays = probation end. Onboarding's existing module assignment keeps working; the sweep tops up and never duplicates (existing open-or-done check by item code).
- PROGRESSION rules: employees with today >= probation end in that position (call: stage is derived from dates, not from a probation decision, so existing staff qualify immediately). Due = assignment date + dueDays.

**Readiness** (new `ReadinessReview`: employee, stage, targetPosition?, required, met, state PENDING | READY | DECIDED, decision APPROVED | DECLINED | OVERRIDDEN, decidedBy, decidedAt, reason). One live row per employee per stage and target, refreshed by the sweep. READY when every mandatory assignment of that stage is passed. Notifications (call): HR and the employee's manager are told when someone becomes READY, and once when probation ends in 14 days with items outstanding.

**Decision:** HR or OWNER (call; branch managers can view and recommend). Approve needs READY. Override (approve while not ready) and Decline require a reason. Recorded in the audit trail.

**UI:** Training gets a "Readiness" tab (ALFRED's verdict per employee, outstanding items, the three decision buttons). The Auto rules tab gains stage, due days, pass score and target position fields.

## Left to the builder
Migration of the unique key; exam submit pass-score change; notification de-duplication; tests for date capping and the override rules.
