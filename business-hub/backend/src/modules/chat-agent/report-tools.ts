import { BadRequestException, Injectable } from '@nestjs/common';
import { d, money } from '../../common/money';
import { PrismaService } from '../../common/prisma/prisma.service';
import { ammanToday, dateOnly } from '../../common/time';
import { InventoryService } from '../inventory/inventory.service';
import { PosReportsService } from '../pos/pos-reports.service';
import { SchedulesService } from '../workforce/schedules.service';

export interface ToolDef {
  name: string;
  description: string;
  params: Record<string, 'date' | 'string' | 'boolean'>;
  run(args: Record<string, unknown>): Promise<unknown>;
}

export const TOOL_ALLOWLIST = ['sales_summary', 'top_items', 'payments_breakdown', 'stock_levels', 'labour_hours'] as const;

const DAY = 86_400_000;
const iso = (dt: Date) => dt.toISOString().slice(0, 10);
const ISO = /^\d{4}-\d{2}-\d{2}$/;

// ponytail: week starts Monday (the tenant default); resolveRange is sync so it does not read the tenant setting.
export function resolveRange(phrase: string, now: Date = new Date()): { from: string; to: string } | null {
  const p = phrase.trim().toLowerCase();
  const today = ammanToday(now);
  const one = (dt: Date) => ({ from: iso(dt), to: iso(dt) });
  const monday = new Date(today.getTime() - ((today.getUTCDay() + 6) % 7) * DAY);
  const month = (offset: number) => {
    const y = today.getUTCFullYear(), m = today.getUTCMonth() + offset;
    return { from: iso(new Date(Date.UTC(y, m, 1))), to: iso(new Date(Date.UTC(y, m + 1, 0))) };
  };
  if (p === 'today') return one(today);
  if (p === 'yesterday') return one(new Date(today.getTime() - DAY));
  if (p === 'this week') return { from: iso(monday), to: iso(new Date(monday.getTime() + 6 * DAY)) };
  if (p === 'last week') return { from: iso(new Date(monday.getTime() - 7 * DAY)), to: iso(new Date(monday.getTime() - DAY)) };
  if (p === 'this month') return month(0);
  if (p === 'last month') return month(-1);
  if (ISO.test(p) && !Number.isNaN(dateOnly(p).getTime())) return { from: p, to: p };
  return null;
}

const jod = (v: unknown) => {
  const [i, f] = money(d(v as string)).toFixed(3).split('.');
  return `${i.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${f} JOD`;
};

function dates(a: Record<string, unknown>) {
  const from = String(a.from ?? ''), to = String(a.to ?? '');
  if (!ISO.test(from) || !ISO.test(to)) throw new BadRequestException('from and to must be YYYY-MM-DD');
  // Jordan is UTC+3 all year: Amman midnight is 21:00 UTC the day before.
  const start = new Date(dateOnly(from).getTime() - 3 * 3_600_000);
  return { from: start, to: new Date(dateOnly(to).getTime() + DAY - 3 * 3_600_000 - 1), fromStr: from, toStr: to };
}

@Injectable()
export class ReportTools {
  constructor(
    private readonly reports: PosReportsService,
    private readonly inventory: InventoryService,
    private readonly schedules: SchedulesService,
    private readonly prisma: PrismaService,
  ) {}

  resolveRange(phrase: string) { return resolveRange(phrase); }

  private sales(a: Record<string, unknown>) {
    const r = dates(a);
    return this.reports.sales({ from: r.from, to: r.to, branchId: a.branchId ? String(a.branchId) : undefined });
  }

  list(): ToolDef[] {
    const range = { from: 'date', to: 'date', branchId: 'string' } as const;
    return [
      {
        name: 'sales_summary', description: 'Sales totals for a date range (money already formatted; quote verbatim).', params: { ...range },
        run: async (a) => {
          const s = await this.sales(a);
          return {
            orders: s.orders, total: jod(s.total), tax: jod(s.tax), refundsTotal: jod(s.refunds.total), netAfterRefunds: jod(s.netAfterRefunds), averageOrder: jod(s.averageOrder),
            byChannel: s.byChannel.map((c) => ({ channel: c.channel, orders: c.orders, total: jod(c.total) })),
          };
        },
      },
      {
        name: 'top_items', description: 'Best selling menu items (max 10) for a date range.', params: { ...range },
        run: async (a) => (await this.sales(a)).topItems.slice(0, 10).map((t) => ({ name: t.name, qty: t.qty, total: jod(t.total) })),
      },
      {
        name: 'payments_breakdown', description: 'Takings by payment method for a date range.', params: { ...range },
        run: async (a) => (await this.sales(a)).byTender.map((t) => ({ method: t.method, amount: jod(t.amount) })),
      },
      {
        name: 'stock_levels', description: 'Stock on hand per product, lowest first (max 25). lowOnly limits to products at or below their minimum.', params: { lowOnly: 'boolean' },
        run: async (a) => {
          const [bal, rules] = await Promise.all([this.inventory.stock({}), this.prisma.db.replenishmentRule.findMany({ where: { active: true } })]);
          const products = await this.prisma.db.product.findMany({ where: { id: { in: [...new Set(bal.map((b) => b.productId))] } } });
          const rows = products.map((p) => {
            const q = bal.filter((b) => b.productId === p.id).reduce((s, b) => s.plus(d(b.qtyBase as any)), d(0));
            const mine = rules.filter((r) => r.productId === p.id);
            const min = mine.length ? mine.reduce((s, r) => s.plus(d(r.minQtyBase as any)), d(0)) : null;
            return { q, min, row: { product: p.name, unit: p.baseUnit, qty: q.toString(), ...(min ? { minQty: min.toString() } : {}) } };
          });
          return rows
            .filter((r) => !a.lowOnly || (r.min && r.q.lte(r.min)))
            .sort((x, y) => x.q.comparedTo(y.q))
            .slice(0, 25)
            .map((r) => r.row);
        },
      },
      {
        name: 'labour_hours', description: 'Scheduled labour minutes and expected overtime totals for a date range. Totals only; no cost.', params: { from: 'date', to: 'date' },
        run: async (a) => {
          const r = dates(a);
          const rows = await this.schedules.summary(r.fromStr, r.toStr);
          return {
            employees: new Set(rows.map((x) => x.employeeId)).size,
            scheduledMinutes: rows.reduce((s, x) => s + x.minutes, 0),
            expectedOvertimeMinutes: rows.reduce((s, x) => s + x.expectedOvertimeMinutes, 0),
          };
        },
      },
    ];
  }
}
