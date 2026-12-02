import { Injectable } from '@nestjs/common';
import { d, money } from '../../common/money';
import { PrismaService } from '../../common/prisma/prisma.service';
import { ammanToday, dateOnly } from '../../common/time';
import { InventoryService } from '../inventory/inventory.service';
import { PosReportsService } from '../pos/pos-reports.service';
import { weekBounds } from '../workforce/common';
import { COUNTED_SHIFTS } from '../workforce/over-hours.service';
import { SchedulesService } from '../workforce/schedules.service';
import { WeekService } from '../workforce/week.service';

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

export function resolveRange(phrase: string, now: Date = new Date(), weekStartsOn = 1): { from: string; to: string } | null {
  const p = phrase.trim().toLowerCase();
  const today = ammanToday(now);
  const one = (dt: Date) => ({ from: iso(dt), to: iso(dt) });
  const monday = weekBounds(today, weekStartsOn).start; // start of the tenant's week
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

const MAX_SPAN_DAYS = 62;
const INVALID = { error: 'invalid arguments' };

// Throws on anything but a real from <= to range of at most 62 days; guard() turns that into the fixed INVALID result.
function dates(a: Record<string, unknown>) {
  const from = String(a.from ?? ''), to = String(a.to ?? '');
  const f = dateOnly(from), t = dateOnly(to);
  if (!ISO.test(from) || !ISO.test(to) || Number.isNaN(f.getTime()) || Number.isNaN(t.getTime()) || iso(f) !== from || iso(t) !== to) throw new Error('bad range');
  if (t < f || (t.getTime() - f.getTime()) / DAY + 1 > MAX_SPAN_DAYS) throw new Error('bad range');
  // Jordan is UTC+3 all year: Amman midnight is 21:00 UTC the day before.
  const start = new Date(f.getTime() - 3 * 3_600_000);
  return { from: start, to: new Date(t.getTime() + DAY - 3 * 3_600_000 - 1), fromStr: from, toStr: to };
}

const guard = (run: ToolDef['run']): ToolDef['run'] => async (a) => { try { dates(a); } catch { return INVALID; } return run(a); };

@Injectable()
export class ReportTools {
  constructor(
    private readonly reports: PosReportsService,
    private readonly inventory: InventoryService,
    private readonly schedules: SchedulesService,
    private readonly prisma: PrismaService,
    private readonly weeks: WeekService,
  ) {}

  async resolveRange(phrase: string) { return resolveRange(phrase, new Date(), await this.weeks.startsOn()); }

  private sales(a: Record<string, unknown>) {
    const r = dates(a);
    return this.reports.sales({ from: r.from, to: r.to, branchId: a.branchId ? String(a.branchId) : undefined });
  }

  list(): ToolDef[] {
    const range = { from: 'date', to: 'date', branchId: 'string' } as const;
    return [
      {
        name: 'sales_summary', description: 'Sales totals for a date range (money already formatted; quote verbatim).', params: { ...range },
        run: guard(async (a) => {
          const s = await this.sales(a);
          return {
            orders: s.orders, total: jod(s.total), tax: jod(s.tax), refundsTotal: jod(s.refunds.total), netAfterRefunds: jod(s.netAfterRefunds), averageOrder: jod(s.averageOrder),
            byChannel: s.byChannel.map((c) => ({ channel: c.channel, orders: c.orders, total: jod(c.total) })),
          };
        }),
      },
      {
        name: 'top_items', description: 'Best selling menu items (max 10) for a date range.', params: { ...range },
        run: guard(async (a) => (await this.sales(a)).topItems.slice(0, 10).map((t) => ({ name: t.name, qty: t.qty, total: jod(t.total) }))),
      },
      {
        name: 'payments_breakdown', description: 'Takings by payment method for a date range.', params: { ...range },
        run: guard(async (a) => (await this.sales(a)).byTender.map((t) => ({ method: t.method, amount: jod(t.amount) }))),
      },
      {
        name: 'stock_levels', description: 'Stock on hand per product, lowest first (max 25). lowOnly limits to products at or below their minimum.', params: { lowOnly: 'boolean' },
        run: async (a) => {
          const rules = await this.prisma.db.replenishmentRule.findMany({ where: { active: true } });
          const low = !!a.lowOnly;
          // lowOnly: par rules are per (product, location); read exactly those balances (inventory.stock is capped at 1000 rows).
          const bal = low
            ? rules.length ? await this.prisma.db.stockBalance.findMany({ where: { OR: rules.map((r) => ({ productId: r.productId, locationId: r.locationId })) } }) : []
            : await this.inventory.stock({});
          const products = await this.prisma.db.product.findMany({ where: { id: { in: [...new Set([...bal.map((b) => b.productId), ...rules.map((r) => r.productId)])] } } });
          const name = new Map(products.map((p) => [p.id, p]));
          if (low) {
            const locs = new Map((await this.prisma.db.stockLocation.findMany({ where: { id: { in: [...new Set(rules.map((r) => r.locationId))] } } })).map((l) => [l.id, l.name]));
            return rules
              .map((r) => {
                const q = d(bal.find((b) => b.productId === r.productId && b.locationId === r.locationId)?.qtyBase as any);
                return { q, min: d(r.minQtyBase as any), row: { product: name.get(r.productId)?.name ?? r.productId, unit: name.get(r.productId)?.baseUnit ?? '', location: locs.get(r.locationId) ?? r.locationId, qty: q.toString(), minQty: d(r.minQtyBase as any).toString() } };
              })
              .filter((r) => r.q.lte(r.min))
              .sort((x, y) => x.q.comparedTo(y.q))
              .slice(0, 25)
              .map((r) => r.row);
          }
          return products
            .map((p) => {
              const q = bal.filter((b) => b.productId === p.id).reduce((s, b) => s.plus(d(b.qtyBase as any)), d(0));
              const mine = rules.filter((r) => r.productId === p.id);
              const min = mine.length ? mine.reduce((s, r) => s.plus(d(r.minQtyBase as any)), d(0)) : null;
              return { q, row: { product: p.name, unit: p.baseUnit, qty: q.toString(), ...(min ? { minQty: min.toString() } : {}) } };
            })
            .sort((x, y) => x.q.comparedTo(y.q))
            .slice(0, 25)
            .map((r) => r.row);
        },
      },
      {
        name: 'labour_hours', description: 'Scheduled labour minutes and distinct employee count for exactly the date range. Totals only; no cost.', params: { from: 'date', to: 'date' },
        run: guard(async (a) => {
          // Exact requested days, from the same counted shifts as SchedulesService.summary. Overtime is weekly, so it is not reported for an arbitrary range.
          const r = dates(a);
          const LIMIT = 20000;
          const shifts = await this.prisma.db.shiftSchedule.findMany({
            where: { status: { in: COUNTED_SHIFTS }, date: { gte: dateOnly(r.fromStr), lte: dateOnly(r.toStr) } },
            select: { employeeId: true, startAt: true, endAt: true },
            take: LIMIT + 1,
          });
          const rows = shifts.slice(0, LIMIT);
          return {
            employees: new Set(rows.map((x) => x.employeeId)).size,
            scheduledMinutes: rows.reduce((s, x) => s + Math.round((x.endAt.getTime() - x.startAt.getTime()) / 60_000), 0),
            ...(shifts.length > LIMIT ? { truncated: true } : {}),
          };
        }),
      },
    ];
  }
}
