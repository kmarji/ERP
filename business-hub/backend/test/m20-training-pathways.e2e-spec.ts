import { INestApplication } from '@nestjs/common';
import { PrismaService } from '../src/common/prisma/prisma.service';
import { Http, auth, createApp, makeUser, newTenant } from './helpers';

const BODY = [
  'Always wash your hands thoroughly before handling any prepared food items.',
  'Refrigerated ingredients must remain below five degrees throughout every service period.',
  'Cleaning chemicals should never be stored beside uncovered ingredients or packaging materials.',
  'Cooked chicken must reach seventy five degrees measured with a calibrated thermometer probe.',
  'Report broken equipment immediately to the shift supervisor using the maintenance logbook.',
].join(' ');

describe('M20 training pathways: probation and progression', () => {
  let app: INestApplication;
  let http: Http;
  let prisma: PrismaService;
  let T: Awaited<ReturnType<typeof newTenant>>;
  let branchId: string, barista: string, lead: string, hr: { token: string }, mgr: { token: string };
  let item: any;
  const post = (path: string, token: string, body: object = {}) => http.post(path).set(auth(token)).send(body);
  const get = (path: string, token: string) => http.get(path).set(auth(token));

  async function employee(key: string, hireDate: Date, probationMonths = 3) {
    const u = await makeUser(http, T, key, 'EMPLOYEE', branchId);
    const e = await prisma.raw.employee.create({ data: { tenantId: T.tenantId, number: `EMP-${key}`, legalEntityId: T.legalEntityId, userId: u.id, name: key, phone: '0790000000', status: 'ACTIVE', hireDate, probationMonths, positionId: barista } });
    await prisma.raw.employeeAssignment.create({ data: { tenantId: T.tenantId, employeeId: e.id, branchId, isPrimary: true, validFrom: new Date('2025-01-01') } });
    return { ...u, empId: e.id };
  }
  const answerAll = async (attemptId: string, correct: boolean) => {
    const at = await prisma.raw.examAttempt.findUniqueOrThrow({ where: { id: attemptId } });
    return (at.questions as any[]).map((q) => ({ questionId: q.id, index: correct ? q.correctIndex : (q.correctIndex + 1) % q.options.length }));
  };
  // Takes the exam; `right` answers correctly.
  async function sit(emp: { token: string }, assignmentId: string, right: boolean) {
    await post(`/me/learning/${assignmentId}/open`, emp.token).expect(201);
    const ex = (await post(`/me/learning/${assignmentId}/exam`, emp.token).expect(201)).body;
    return (await post(`/me/learning/attempts/${ex.attemptId}/submit`, emp.token, { answers: await answerAll(ex.attemptId, right) }).expect(201)).body;
  }
  const mine = async (emp: { token: string }) => (await get('/me/learning', emp.token).expect(200)).body as any[];

  beforeAll(async () => {
    ({ app, http, prisma } = await createApp());
    T = await newTenant(http, 'm20');
    branchId = (await post('/org/branches', T.token, { legalEntityId: T.legalEntityId, code: 'B1', name: 'Abdoun' }).expect(201)).body.id;
    mgr = await makeUser(http, T, 'mgr', 'BRANCH_MANAGER', branchId);
    hr = await makeUser(http, T, 'hr', 'HR');
    barista = (await prisma.raw.jobPosition.create({ data: { tenantId: T.tenantId, title: 'Barista', titleAr: 'باريستا', payBandMin: 400, payBandMax: 600 } })).id;
    lead = (await prisma.raw.jobPosition.create({ data: { tenantId: T.tenantId, title: 'Shift Leader', titleAr: 'قائد وردية', payBandMin: 600, payBandMax: 800 } })).id;
    item = (await post('/ops/library', hr.token, { kind: 'TRAINING', title: 'Food safety basics', body: BODY, passScore: 60, maxAttempts: 2, questionsPerAttempt: 3 }).expect(201)).body;
    await post(`/ops/library/${item.code}/generate-questions`, hr.token, { count: 5 }).expect(201);
    const drafts = (await get(`/ops/library/${item.code}/questions?status=DRAFT`, hr.token).expect(200)).body;
    for (const q of drafts.slice(0, 3)) await post(`/ops/questions/${q.id}/decide`, hr.token, { approve: true }).expect(201);
  });
  afterAll(() => app.close());

  it('validates rules: progression needs a target, only progression may have one', async () => {
    const base = { positionId: barista, itemCode: item.code };
    await post('/ops/training-rules', hr.token, { ...base, stage: 'PROGRESSION' }).expect(400);
    await post('/ops/training-rules', hr.token, { ...base, stage: 'PROBATION', targetPositionId: lead }).expect(400);
    await post('/ops/training-rules', hr.token, { ...base, stage: 'PROGRESSION', targetPositionId: 'nope' }).expect(400);
  });

  it('probation rule reaches only people in probation, due by the probation end, with its own pass score', async () => {
    const newbie = await employee('newbie', new Date());
    const tenured = await employee('tenured', new Date('2025-01-01'));
    await post('/ops/training-rules', hr.token, { positionId: barista, itemCode: item.code, stage: 'PROBATION', dueDays: 365, passScore: 100 }).expect(201);
    const rows = await mine(newbie);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ stage: 'PROBATION', requiredScore: 100 });
    const end = new Date(); end.setUTCMonth(end.getUTCMonth() + 3);
    expect(new Date(rows[0].dueDate).getTime()).toBeLessThanOrEqual(end.getTime()); // capped at probation end
    expect(await mine(tenured)).toHaveLength(0);
    expect((await post('/ops/training-rules/apply', hr.token).expect(201)).body.assigned).toBe(0); // once only
  });

  it('readiness: not ready until every item passes; notified once; decisions need HR and reasons', async () => {
    const newbie = (await prisma.raw.employee.findFirstOrThrow({ where: { tenantId: T.tenantId, name: 'newbie' } }));
    const login = (await http.post('/auth/login').send({ tenant: T.slug, email: `newbie@${T.slug}.test`, password: 'correct-horse-battery' })).body.accessToken as string;
    const emp = { token: login };
    const a = (await mine(emp))[0];
    const first = await sit(emp, a.id, false); // a failed try; the rule asks for 100
    expect(first.passed).toBe(false);
    let review = (await get('/ops/readiness?stage=PROBATION', hr.token).expect(200)).body.find((r: any) => r.employeeId === newbie.id);
    expect(review).toMatchObject({ state: 'PENDING', met: 0, required: 1 });
    expect(review.outstanding).toHaveLength(1);
    await post(`/ops/readiness/${review.id}/decide`, mgr.token, { decision: 'APPROVED' }).expect(403); // branch manager cannot decide
    await post(`/ops/readiness/${review.id}/decide`, hr.token, { decision: 'APPROVED' }).expect(400); // not ready: override needs a reason
    await post(`/ops/readiness/${review.id}/decide`, hr.token, { decision: 'DECLINED' }).expect(400);
    const second = await sit(emp, a.id, true);
    expect(second.passed).toBe(true);
    review = (await get('/ops/readiness?stage=PROBATION', hr.token).expect(200)).body.find((r: any) => r.employeeId === newbie.id);
    expect(review).toMatchObject({ state: 'READY', met: 1, required: 1 });
    await post('/ops/training-rules/apply', hr.token).expect(201); // re-running the sweep must not notify again
    expect(await prisma.raw.notification.count({ where: { tenantId: T.tenantId, title: { contains: 'newbie has passed all probation' } } })).toBe(1);
    const done = (await post(`/ops/readiness/${review.id}/decide`, hr.token, { decision: 'APPROVED' }).expect(201)).body;
    expect(done).toMatchObject({ state: 'DECIDED', decision: 'APPROVED' });
    await post(`/ops/readiness/${review.id}/decide`, hr.token, { decision: 'DECLINED', reason: 'x' }).expect(409);
    expect(await prisma.raw.auditEvent.count({ where: { tenantId: T.tenantId, action: 'readiness.decided' } })).toBe(1);
  });

  it('override: approving before all items pass is recorded as OVERRIDDEN with the reason', async () => {
    const ollie = await employee('ollie', new Date());
    await post('/ops/training-rules/apply', hr.token).expect(201);
    const a = (await mine(ollie))[0];
    await sit(ollie, a.id, false);
    await post('/ops/training-rules/apply', hr.token).expect(201);
    const r = (await get('/ops/readiness?stage=PROBATION', hr.token).expect(200)).body.find((x: any) => x.employeeId === ollie.empId);
    expect(r.state).toBe('PENDING');
    const d = (await post(`/ops/readiness/${r.id}/decide`, hr.token, { decision: 'APPROVED', reason: 'Strong on the floor' }).expect(201)).body;
    expect(d).toMatchObject({ decision: 'OVERRIDDEN', reason: 'Strong on the floor' });
  });

  it('nobody decides their own readiness review', async () => {
    const hrUser = (await prisma.raw.user.findFirstOrThrow({ where: { tenantId: T.tenantId, email: `hr@${T.slug}.test` } })).id;
    const e = await prisma.raw.employee.create({ data: { tenantId: T.tenantId, number: 'EMP-hrself', legalEntityId: T.legalEntityId, userId: hrUser, name: 'hrself', phone: '0790000000', status: 'ACTIVE', hireDate: new Date(), probationMonths: 3, positionId: barista } });
    const review = await prisma.raw.readinessReview.create({ data: { tenantId: T.tenantId, employeeId: e.id, stage: 'PROBATION', required: 1, met: 1, state: 'READY' } });
    await post(`/ops/readiness/${review.id}/decide`, hr.token, { decision: 'APPROVED' }).expect(403);
  });

  it('progression rule reaches tenured staff only and readiness points at the target position', async () => {
    await post('/ops/training-rules', hr.token, { positionId: barista, itemCode: item.code, stage: 'PROGRESSION', targetPositionId: lead, dueDays: 30 }).expect(201);
    const tenured = (await prisma.raw.employee.findFirstOrThrow({ where: { tenantId: T.tenantId, name: 'tenured' } }));
    const a = await prisma.raw.trainingAssignment.findFirstOrThrow({ where: { tenantId: T.tenantId, employeeId: tenured.id } });
    expect(a.stage).toBe('PROGRESSION');
    expect(await prisma.raw.trainingAssignment.count({ where: { tenantId: T.tenantId, stage: 'PROGRESSION', employeeId: { not: tenured.id } } })).toBe(0);
    await prisma.raw.trainingAssignment.update({ where: { id: a.id }, data: { status: 'PASSED' } });
    await post('/ops/training-rules/apply', hr.token).expect(201);
    const r = (await get('/ops/readiness?stage=PROGRESSION', hr.token).expect(200)).body.find((x: any) => x.employeeId === tenured.id);
    expect(r).toMatchObject({ state: 'READY', targetPosition: 'Shift Leader' });
  });

  it('an employee with no probation gets no probation training or review', async () => {
    const free = await employee('free', new Date(), 0);
    expect((await mine(free)).filter((x) => x.stage === 'PROBATION')).toHaveLength(0);
  });
});
