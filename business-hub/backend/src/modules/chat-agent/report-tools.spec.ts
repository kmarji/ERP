import { ReportTools, TOOL_ALLOWLIST } from './report-tools';

const LEAKY = { employeeName: 'X', phone: '07', iban: 'JO', nationalId: '99', wage: '5' };
const FORBIDDEN = Object.keys(LEAKY);

function make() {
  const reports = {
    sales: jest.fn().mockResolvedValue({
      orders: 3, total: '1234.5', tax: '10', refunds: { count: 1, total: '4' }, netAfterRefunds: '1230.5', averageOrder: '411.5',
      byChannel: [{ channel: 'DINE_IN', orders: 3, total: '1234.5', ...LEAKY }],
      byTender: [{ method: 'CASH', amount: '1234.5', ...LEAKY }],
      topItems: [{ menuItemId: 'm', name: 'Burger', qty: 4, total: '40', ...LEAKY }],
    }),
  };
  const inventory = { stock: jest.fn().mockResolvedValue([{ productId: 'p1', locationId: 'l', qtyBase: '2', ...LEAKY }]) };
  const schedules = { summary: jest.fn().mockResolvedValue([{ employeeId: 'e1', weekStart: '2026-11-30', minutes: 600, expectedOvertimeMinutes: 30, ...LEAKY }]) };
  const prisma = {
    db: {
      product: { findMany: jest.fn().mockResolvedValue([{ id: 'p1', name: 'Flour', baseUnit: 'kg', ...LEAKY }]) },
      replenishmentRule: { findMany: jest.fn().mockResolvedValue([{ productId: 'p1', locationId: 'l', minQtyBase: '5', ...LEAKY }]) },
      stockBalance: { findMany: jest.fn().mockResolvedValue([{ productId: 'p1', locationId: 'l', qtyBase: '2', ...LEAKY }]) },
      stockLocation: { findMany: jest.fn().mockResolvedValue([{ id: 'l', name: 'Kitchen' }, { id: 'w', name: 'Warehouse' }]) },
      shiftTemplate: { findMany: jest.fn().mockResolvedValue([]) },
      shiftSchedule: { findMany: jest.fn().mockResolvedValue([{ employeeId: 'e1', date: new Date('2026-12-02T00:00:00Z'), startAt: new Date('2026-12-02T06:00:00Z'), endAt: new Date('2026-12-02T14:00:00Z'), templateId: null, ...LEAKY }]) },
    },
  };
  const weeks = { startsOn: jest.fn().mockResolvedValue(1) };
  return { tools: new ReportTools(reports as any, inventory as any, schedules as any, prisma as any, weeks as any), reports, schedules, prisma, weeks };
}

describe('ReportTools', () => {
  afterEach(() => jest.useRealTimers());

  it('registers exactly the allowlist', () => {
    expect(make().tools.list().map((t) => t.name)).toEqual([...TOOL_ALLOWLIST]);
  });

  it.each([...TOOL_ALLOWLIST])('%s leaks no personal or wage keys', async (name) => {
    const t = make().tools.list().find((x) => x.name === name)!;
    const out = JSON.stringify(await t.run({ from: '2026-12-01', to: '2026-12-02' }));
    for (const k of FORBIDDEN) expect(out).not.toContain(k);
    expect(out).not.toContain('e1');
  });

  it('formats money and aggregates labour', async () => {
    const { tools } = make();
    const by = (n: string) => tools.list().find((t) => t.name === n)!;
    expect(((await by('sales_summary').run({ from: '2026-12-01', to: '2026-12-01' })) as any).total).toBe('1,234.500 JOD');
    expect(await by('stock_levels').run({})).toEqual([{ product: 'Flour', unit: 'kg', qty: '2', minQty: '5' }]);
  });

  it('labour_hours counts only shifts inside the requested day', async () => {
    const { tools, prisma } = make();
    const day = (d: string, a: string, b: string, e = 'e1') => ({ employeeId: e, date: new Date(`${d}T00:00:00Z`), startAt: new Date(`${d}T${a}:00Z`), endAt: new Date(`${d}T${b}:00Z`), templateId: null });
    const all = [day('2026-12-01', '06:00', '14:00'), day('2026-12-02', '06:00', '14:00'), day('2026-12-02', '06:00', '10:00', 'e2'), day('2026-12-03', '06:00', '14:00')];
    prisma.db.shiftSchedule.findMany.mockImplementation(async ({ where }: any) => all.filter((x) => x.date >= where.date.gte && x.date <= where.date.lte));
    const out: any = await tools.list().find((t) => t.name === 'labour_hours')!.run({ from: '2026-12-02', to: '2026-12-02' });
    expect(out).toEqual({ employees: 2, scheduledMinutes: 720 });
    expect(JSON.stringify(out)).not.toContain('e1');
  });

  describe('stock_levels lowOnly', () => {
    const low = (t: any) => t.list().find((x: any) => x.name === 'stock_levels').run({ lowOnly: true });
    it('flags a location below its own minimum even if another holds plenty', async () => {
      const { tools, prisma } = make();
      prisma.db.replenishmentRule.findMany.mockResolvedValue([{ productId: 'p1', locationId: 'l', minQtyBase: '5' }, { productId: 'p1', locationId: 'w', minQtyBase: '5' }]);
      prisma.db.stockBalance.findMany.mockResolvedValue([{ productId: 'p1', locationId: 'l', qtyBase: '2' }, { productId: 'p1', locationId: 'w', qtyBase: '100' }]);
      expect(await low(tools)).toEqual([{ product: 'Flour', unit: 'kg', location: 'Kitchen', qty: '2', minQty: '5' }]);
    });
    it('includes rule products with no balance row as qty 0, and queries balances directly', async () => {
      const { tools, prisma } = make();
      prisma.db.stockBalance.findMany.mockResolvedValue([]);
      expect(await low(tools)).toEqual([{ product: 'Flour', unit: 'kg', location: 'Kitchen', qty: '0', minQty: '5' }]);
      expect(prisma.db.stockBalance.findMany).toHaveBeenCalled();
    });
    it('does not use the capped inventory.stock list', async () => {
      const { tools } = make();
      const inv = (tools as any).inventory;
      await low(tools);
      expect(inv.stock).not.toHaveBeenCalled();
    });
  });

  describe('range validation', () => {
    const bad = { error: 'invalid arguments' };
    const RANGE_TOOLS = ['sales_summary', 'top_items', 'payments_breakdown', 'labour_hours'];
    const run = (n: string, from: string, to: string) => { const m = make(); return m.tools.list().find((t) => t.name === n)!.run({ from, to }); };
    it.each(RANGE_TOOLS)('%s rejects bad ranges with a fixed error', async (n) => {
      expect(await run(n, 'nope', 'x')).toEqual(bad);
      expect(await run(n, '2026-12-05', '2026-12-01')).toEqual(bad);
      expect(await run(n, '2026-13-45', '2026-13-45')).toEqual(bad);
      expect(await run(n, '2026-01-01', '2026-03-05')).toEqual(bad); // 64 days
    });
    it.each(RANGE_TOOLS)('%s accepts a 62 day span', async (n) => {
      expect(await run(n, '2026-01-01', '2026-03-03')).not.toEqual(bad);
    });
    it('labour_hours selects only needed columns, bounded', async () => {
      const m = make();
      await m.tools.list().find((t) => t.name === 'labour_hours')!.run({ from: '2026-12-01', to: '2026-12-01' });
      const arg = m.prisma.db.shiftSchedule.findMany.mock.calls[0][0];
      expect(arg.select).toEqual({ employeeId: true, startAt: true, endAt: true });
      expect(arg.take).toBe(20001);
    });
    it('labour_hours flags truncation', async () => {
      const m = make();
      const row = { employeeId: 'e1', startAt: new Date('2026-12-01T06:00:00Z'), endAt: new Date('2026-12-01T07:00:00Z') };
      m.prisma.db.shiftSchedule.findMany.mockResolvedValue(Array(20001).fill(row));
      const out: any = await m.tools.list().find((t) => t.name === 'labour_hours')!.run({ from: '2026-12-01', to: '2026-12-01' });
      expect(out.truncated).toBe(true);
    });
  });


  describe('resolveRange', () => {
    beforeEach(() => { jest.useFakeTimers(); jest.setSystemTime(new Date('2026-12-02T21:30:00Z')); });
    const r = (p: string) => make().tools.resolveRange(p);
    const sunday = async (p: string) => { const m = make(); m.weeks.startsOn.mockResolvedValue(0); return m.tools.resolveRange(p); };
    it('uses Amman time', async () => {
      expect(await r('yesterday')).toEqual({ from: '2026-12-02', to: '2026-12-02' });
      expect(await r('today')).toEqual({ from: '2026-12-03', to: '2026-12-03' });
    });
    it('weeks and months', async () => {
      expect(await r('this week')).toEqual({ from: '2026-11-30', to: '2026-12-06' });
      expect(await r('last week')).toEqual({ from: '2026-11-23', to: '2026-11-29' });
      expect(await r('this month')).toEqual({ from: '2026-12-01', to: '2026-12-31' });
      expect(await r('last month')).toEqual({ from: '2026-11-01', to: '2026-11-30' });
      expect(await r('2026-10-05')).toEqual({ from: '2026-10-05', to: '2026-10-05' });
      expect(await r('whenever')).toBeNull();
    });
    it('uses the tenant week start', async () => {
      expect(await sunday('this week')).toEqual({ from: '2026-11-29', to: '2026-12-05' });
      expect(await sunday('last week')).toEqual({ from: '2026-11-22', to: '2026-11-28' });
    });
  });
});
