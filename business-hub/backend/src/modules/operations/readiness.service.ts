import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../common/prisma/prisma.service';
import { currentTenantId, RequestUser } from '../../common/tenancy/tenant-context';
import { AuditService } from '../audit/audit.service';
import { NotificationsService } from '../notifications/notifications.module';
import { ownDutyRule } from '../audit/owner-override';
import { MANAGERS } from '../workforce/common';
import { inProbation, probationEnd } from './training-stage';

const DAY = 86_400_000;
const DUE_SOON_DAYS = 14;

// ALFRED's verdict: READY when every mandatory item of a stage is passed. It only advises; management decides (see decide()).
@Injectable()
export class ReadinessService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService, private readonly notes: NotificationsService) {}

  async refresh(now = new Date()) {
    const rows = await this.prisma.db.trainingAssignment.findMany({ where: { stage: { not: null }, ruleId: { not: null } } });
    const rules = new Map((await this.prisma.db.trainingRule.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.ruleId!))] } } })).map((r) => [r.id, r]));
    const groups = new Map<string, { employeeId: string; stage: string; target: string; passed: number; total: number }>();
    for (const a of rows) {
      const target = a.stage === 'PROGRESSION' ? rules.get(a.ruleId!)?.targetPositionId ?? '' : '';
      const key = `${a.employeeId}|${a.stage}|${target}`;
      const g = groups.get(key) ?? { employeeId: a.employeeId, stage: a.stage!, target, passed: 0, total: 0 };
      g.total++;
      if (a.status === 'PASSED') g.passed++;
      groups.set(key, g);
    }
    for (const g of groups.values()) {
      const emp = await this.prisma.db.employee.findFirst({ where: { id: g.employeeId } });
      if (!emp || !['ACTIVE', 'ONBOARDING'].includes(emp.status)) continue;
      const where = { tenantId_employeeId_stage_targetPositionId: { tenantId: currentTenantId(), employeeId: g.employeeId, stage: g.stage, targetPositionId: g.target } };
      const old = await this.prisma.db.readinessReview.findUnique({ where });
      if (old?.state === 'DECIDED') continue;
      const ready = g.total > 0 && g.passed === g.total;
      const review = await this.prisma.db.readinessReview.upsert({ where, create: { tenantId: currentTenantId(), employeeId: g.employeeId, stage: g.stage, targetPositionId: g.target, required: g.total, met: g.passed, state: ready ? 'READY' : 'PENDING' }, update: { required: g.total, met: g.passed, state: ready ? 'READY' : 'PENDING' } });
      const label = g.stage === 'PROBATION' ? 'probation' : 'progression';
      if (ready && !review.notifiedReady) {
        // claim first so two sweeps cannot both notify
        if ((await this.prisma.db.readinessReview.updateMany({ where: { id: review.id, notifiedReady: false }, data: { notifiedReady: true } })).count)
          await this.notes.notify({ roleKey: 'HR', title: `${emp.name} has passed all ${label} training`, body: 'Open Training → Readiness to decide.' });
      } else if (!ready && g.stage === 'PROBATION' && inProbation(emp, now) && probationEnd(emp).getTime() - now.getTime() <= DUE_SOON_DAYS * DAY && !review.notifiedDue) {
        if ((await this.prisma.db.readinessReview.updateMany({ where: { id: review.id, notifiedDue: false }, data: { notifiedDue: true } })).count)
          await this.notes.notify({ roleKey: 'HR', title: `${emp.name}'s probation ends ${probationEnd(emp).toISOString().slice(0, 10)} with ${g.total - g.passed} training item(s) outstanding` });
      }
    }
  }

  private scope(user: RequestUser) {
    return user.roles.filter((r) => MANAGERS.includes(r.key as any)).map((r) => r.branchId);
  }

  // Managers see the employees of their branches; company-wide roles see everyone.
  async list(user: RequestUser, stage?: string) {
    const b = this.scope(user);
    let employeeIds: string[] | undefined;
    if (!b.includes(null)) employeeIds = [...new Set((await this.prisma.db.employeeAssignment.findMany({ where: { branchId: { in: b as string[] }, OR: [{ validTo: null }, { validTo: { gte: new Date() } }] } })).map((a) => a.employeeId))];
    const reviews = await this.prisma.db.readinessReview.findMany({ where: { stage, employeeId: employeeIds ? { in: employeeIds } : undefined }, orderBy: [{ state: 'desc' }, { updatedAt: 'desc' }], take: 300 });
    const emps = await this.prisma.db.employee.findMany({ where: { id: { in: reviews.map((r) => r.employeeId) } }, select: { id: true, name: true, number: true } });
    const positions = await this.prisma.db.jobPosition.findMany({ where: { id: { in: reviews.map((r) => r.targetPositionId).filter(Boolean) } }, select: { id: true, title: true } });
    const out = [];
    for (const r of reviews) {
      const open = await this.prisma.db.trainingAssignment.findMany({ where: { employeeId: r.employeeId, stage: r.stage, status: { not: 'PASSED' } }, select: { title: true, status: true, dueDate: true } });
      out.push({ ...r, employee: emps.find((e) => e.id === r.employeeId), targetPosition: positions.find((p) => p.id === r.targetPositionId)?.title ?? null, outstanding: open });
    }
    return out;
  }

  // The final decision is management's. Approving someone who is not READY is an override and needs a reason; so does declining.
  async decide(id: string, input: { decision: 'APPROVED' | 'DECLINED'; reason?: string }, user: RequestUser) {
    if (!user.roles.some((r) => r.branchId === null && ['OWNER', 'HR'].includes(r.key))) throw new ForbiddenException('Only HR or the owner can decide');
    const r = await this.prisma.db.readinessReview.findFirst({ where: { id } });
    if (!r) throw new NotFoundException('Review not found');
    if (r.state === 'DECIDED') throw new ConflictException('Already decided');
    const emp = await this.prisma.db.employee.findFirst({ where: { id: r.employeeId } });
    await ownDutyRule(emp?.userId === user.id, user, this.audit, 'ReadinessReview', id, 'You cannot decide your own readiness review');
    const reason = input.reason?.trim();
    const override = input.decision === 'APPROVED' && r.state !== 'READY';
    if ((override || input.decision === 'DECLINED') && !reason) throw new BadRequestException(override ? 'Approving before all training is passed is an override: give a reason' : 'Give a reason for declining');
    const decision = override ? 'OVERRIDDEN' : input.decision;
    const done = await this.prisma.db.readinessReview.updateMany({ where: { id, state: { not: 'DECIDED' } }, data: { state: 'DECIDED', decision, decidedBy: user.id, decidedAt: new Date(), reason: reason ?? null } });
    if (!done.count) throw new ConflictException('Already decided');
    await this.audit.record({ action: 'readiness.decided', entityType: 'ReadinessReview', entityId: id, before: { state: r.state, met: r.met, required: r.required }, after: { stage: r.stage, employeeId: r.employeeId, decision, reason } });
    return this.prisma.db.readinessReview.findFirstOrThrow({ where: { id } });
  }
}
