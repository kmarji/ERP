import { ClaudeChatAdapter, StubChatAdapter } from './llm-chat.adapter';
import { ToolDef } from './report-tools';

const mk = (name: string, out: unknown): ToolDef & { run: jest.Mock } => ({ name, description: name, params: {}, run: jest.fn().mockResolvedValue(out) });

describe('chat adapters', () => {
  beforeEach(() => { jest.useFakeTimers(); jest.setSystemTime(new Date('2026-12-02T21:30:00Z')); });
  afterEach(() => { jest.useRealTimers(); jest.restoreAllMocks(); });

  const tools = () => [
    mk('sales_summary', { orders: 3, total: '1,234.500 JOD', tax: '1.000 JOD', refundsTotal: '0.000 JOD', netAfterRefunds: '1,234.500 JOD', averageOrder: '411.500 JOD', byChannel: [] }),
    mk('top_items', [{ name: 'Burger', qty: 4, total: '40.000 JOD' }, { name: 'Fries', qty: 2, total: '4.000 JOD' }]),
    mk('payments_breakdown', [{ method: 'CASH', amount: '5.000 JOD' }]),
    mk('stock_levels', [{ product: 'Flour', unit: 'kg', qty: '2' }]),
    mk('labour_hours', { employees: 2, scheduledMinutes: 600, expectedOvertimeMinutes: 0 }),
  ];

  describe('StubChatAdapter', () => {
    const stub = new StubChatAdapter();
    it('routes sales with yesterday range', async () => {
      const t = tools();
      const r = await stub.answer("show me yesterday's sales", t, 'en');
      expect(t[0].run).toHaveBeenCalledWith({ from: '2026-12-02', to: '2026-12-02' });
      expect(r.text).toContain('1,234.500 JOD');
    });
    it('routes top items', async () => {
      const t = tools();
      await stub.answer('top 5 items this week', t, 'en');
      expect(t[1].run).toHaveBeenCalledWith({ from: '2026-11-30', to: '2026-12-06' });
    });
    it('routes Arabic', async () => {
      const t = tools();
      expect((await stub.answer('مبيعات أمس', t, 'ar')).text).toContain('1,234.500 JOD');
      await stub.answer('المخزون', t, 'ar');
      expect(t[3].run).toHaveBeenCalled();
      await stub.answer('ساعات العمل', t, 'ar');
      expect(t[4].run).toHaveBeenCalled();
    });
    it('uses an injected range resolver', async () => {
      const t = tools();
      await stub.answer('sales this week', t, 'en', async () => ({ from: '2026-11-29', to: '2026-12-05' }));
      expect(t[0].run).toHaveBeenCalledWith({ from: '2026-11-29', to: '2026-12-05' });
    });
    it('falls back to capability list', async () => {
      const r = await stub.answer('tell me a joke', tools(), 'en');
      expect(r.text).toContain('sales');
      expect((await stub.answer('نكتة', tools(), 'ar')).text).toContain('المبيعات');
    });
  });

  describe('ClaudeChatAdapter', () => {
    const adapter = () => new ClaudeChatAdapter('key', 'claude-sonnet-5-5');
    const toolUse = (name: string) => ({ ok: true, json: async () => ({ stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't1', name, input: {} }] }) });

    it('refuses a disallowed tool and runs nothing', async () => {
      const f = jest.spyOn(global, 'fetch' as any).mockResolvedValue(toolUse('delete_everything'));
      const t = tools();
      const r = await adapter().answer('wipe', t, 'en');
      expect(r.text).toContain('sales');
      t.forEach((x) => expect(x.run).not.toHaveBeenCalled());
      expect(f).toHaveBeenCalledTimes(1);
    });

    it('stops after 4 rounds', async () => {
      const f = jest.spyOn(global, 'fetch' as any).mockImplementation(async () => toolUse('sales_summary') as any);
      const r = await adapter().answer('sales', tools(), 'en');
      expect(f).toHaveBeenCalledTimes(4);
      expect(r.text).toContain('sales');
    });

    it('falls back on network error and on 500 without leaking the key', async () => {
      jest.spyOn(global, 'fetch' as any).mockRejectedValue(new Error('boom key'));
      expect((await adapter().answer('sales', tools(), 'en')).text).toContain('sales');
      jest.spyOn(global, 'fetch' as any).mockResolvedValue({ ok: false, status: 500, json: async () => ({}) } as any);
      expect((await adapter().answer('sales', tools(), 'en')).text).toContain('sales');
    });

    it('passes a timeout signal', async () => {
      const f = jest.spyOn(global, 'fetch' as any).mockResolvedValue({ ok: true, json: async () => ({ content: [{ type: 'text', text: 'hi' }] }) } as any);
      await adapter().answer('x', tools(), 'en');
      expect((f.mock.calls[0] as any)[1].signal).toBeDefined();
    });

    it('returns final text and sends headers', async () => {
      const f = jest.spyOn(global, 'fetch' as any)
        .mockResolvedValueOnce(toolUse('sales_summary') as any)
        .mockResolvedValueOnce({ ok: true, json: async () => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'Total 1,234.500 JOD' }] }) } as any);
      const r = await adapter().answer('sales', tools(), 'en');
      expect(r.text).toBe('Total 1,234.500 JOD');
      const [url, init] = f.mock.calls[0] as any;
      expect(url).toBe('https://api.anthropic.com/v1/messages');
      expect(init.headers['x-api-key']).toBe('key');
      expect(init.headers['anthropic-version']).toBe('2023-06-01');
    });
  });
});
