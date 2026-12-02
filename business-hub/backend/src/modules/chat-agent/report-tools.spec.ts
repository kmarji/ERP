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
    },
  };
  return { tools: new ReportTools(reports as any, inventory as any, schedules as any, prisma as any), reports, schedules };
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
    expect(await by('labour_hours').run({ from: '2026-12-01', to: '2026-12-01' })).toEqual({ employees: 1, scheduledMinutes: 600, expectedOvertimeMinutes: 30 });
    expect(await by('stock_levels').run({ lowOnly: true })).toEqual([{ product: 'Flour', unit: 'kg', qty: '2', minQty: '5' }]);
  });

  it('rejects bad dates', async () => {
    await expect(make().tools.list()[0].run({ from: 'nope', to: 'x' })).rejects.toThrow();
  });

  describe('resolveRange', () => {
    beforeEach(() => { jest.useFakeTimers(); jest.setSystemTime(new Date('2026-12-02T21:30:00Z')); });
    const r = (p: string) => make().tools.resolveRange(p);
    it('uses Amman time', () => {
      expect(r('yesterday')).toEqual({ from: '2026-12-02', to: '2026-12-02' });
      expect(r('today')).toEqual({ from: '2026-12-03', to: '2026-12-03' });
    });
    it('weeks and months', () => {
      expect(r('this week')).toEqual({ from: '2026-11-30', to: '2026-12-06' });
      expect(r('last week')).toEqual({ from: '2026-11-23', to: '2026-11-29' });
      expect(r('this month')).toEqual({ from: '2026-12-01', to: '2026-12-31' });
      expect(r('last month')).toEqual({ from: '2026-11-01', to: '2026-11-30' });
      expect(r('2026-10-05')).toEqual({ from: '2026-10-05', to: '2026-10-05' });
      expect(r('whenever')).toBeNull();
    });
  });
});
