import { Logger } from '@nestjs/common';
import { resolveRange, ToolDef } from './report-tools';

export type RangeResolver = (phrase: string) => Promise<{ from: string; to: string } | null>;
// fallback: the model could not be used (outage, bad key, bad reply); the text is the capability list.
export interface ChatTurnResult { text: string; fallback?: boolean }

export abstract class LlmChatAdapter {
  abstract answer(question: string, tools: ToolDef[], lang: 'en' | 'ar', resolve?: RangeResolver): Promise<ChatTurnResult>;
}

const CAPABILITIES = {
  en: 'I can answer read-only questions about: sales (today, yesterday, this week, last week, this month, last month), top items, payments, stock levels and low stock, and scheduled labour hours.',
  ar: 'يمكنني الإجابة عن أسئلة للقراءة فقط حول: المبيعات (اليوم، أمس، هذا الأسبوع، الأسبوع الماضي، هذا الشهر، الشهر الماضي)، الأصناف الأكثر مبيعا، المدفوعات، المخزون والمخزون المنخفض، وساعات العمل المجدولة.',
};

const AR_PHRASES: [string, string][] = [['الأسبوع الماضي', 'last week'], ['الشهر الماضي', 'last month'], ['هذا الأسبوع', 'this week'], ['هذا الشهر', 'this month'], ['أمس', 'yesterday'], ['اليوم', 'today']];
const EN_PHRASES = ['last week', 'last month', 'this week', 'this month', 'yesterday', 'today'];

async function rangeIn(q: string, resolve: RangeResolver) {
  const hit = EN_PHRASES.find((p) => q.includes(p)) ?? AR_PHRASES.find(([a]) => q.includes(a))?.[1] ?? q.match(/\d{4}-\d{2}-\d{2}/)?.[0] ?? 'today';
  return (await resolve(hit))!;
}

const has = (q: string, words: string[]) => words.some((w) => q.includes(w));

// Deterministic keyword router: used without an LLM key, and in tests.
export class StubChatAdapter extends LlmChatAdapter {
  async answer(question: string, tools: ToolDef[], lang: 'en' | 'ar', resolve: RangeResolver = async (p) => resolveRange(p)): Promise<ChatTurnResult> {
    const q = question.toLowerCase();
    const name = has(q, ['top', 'best', 'الأكثر']) ? 'top_items'
      : has(q, ['payment', 'cash', 'card', 'دفع', 'مدفوع']) ? 'payments_breakdown'
      : has(q, ['stock', 'low', 'inventory', 'المخزون', 'مخزون']) ? 'stock_levels'
      : has(q, ['labour', 'labor', 'hours', 'ساعات']) ? 'labour_hours'
      : has(q, ['sales', 'revenue', 'مبيعات']) ? 'sales_summary' : null;
    const tool = tools.find((t) => t.name === name);
    if (!tool) return { text: CAPABILITIES[lang] };
    const r = await rangeIn(q, resolve);
    const args = name === 'stock_levels' ? { lowOnly: has(q, ['low', 'منخفض']) } : r;
    const out: any = await tool.run(args);
    if (out?.error) return { text: lang === 'ar' ? 'مدخلات غير صالحة.' : 'Invalid arguments.' };
    const span = r.from === r.to ? r.from : `${r.from} to ${r.to}`;
    const j = (v: unknown) => JSON.stringify(v);
    return { text: name === 'sales_summary' ? `Sales ${span}: ${out.orders} orders, total ${out.total}, tax ${out.tax}, net after refunds ${out.netAfterRefunds}, average order ${out.averageOrder}.` : `${name} ${name === 'stock_levels' ? '' : span}: ${j(out)}`.replace('  ', ' ') };
  }
}

type Day = { from: string; to: string };
const SYSTEM = (lang: string, today: Day, yesterday: Day, week: Day) => `You are Alfred, a dependable right hand to the restaurant owner: calm, concise, discreet and clear. Explain rather than overwhelm. The owner leads; you make them more capable. No emojis. Today in Amman is ${today.from}; yesterday is ${yesterday.from}; this week is ${week.from}..${week.to}. Pass dates to tools as YYYY-MM-DD. You answer questions for a restaurant owner using only the provided tools. Answer only from tool results; never invent numbers. Money values in tool results are preformatted strings such as "1,234.500 JOD": quote them verbatim. Reply in the user's language (${lang === 'ar' ? 'Arabic' : 'English'}). Plain text only, no tables.`;
const MAX_ROUNDS = 4;

export class ClaudeChatAdapter extends LlmChatAdapter {
  private readonly log = new Logger(ClaudeChatAdapter.name);
  constructor(private readonly apiKey: string, private readonly model: string = process.env.CHAT_LLM_MODEL || 'claude-sonnet-5-5') { super(); }

  async answer(question: string, tools: ToolDef[], lang: 'en' | 'ar', resolve: RangeResolver = async (p) => resolveRange(p)): Promise<ChatTurnResult> {
    const fallback = { text: CAPABILITIES[lang], fallback: true };
    const [today, yesterday, week] = await Promise.all(['today', 'yesterday', 'this week'].map(async (p) => (await resolve(p))!));
    const system = SYSTEM(lang, today, yesterday, week);
    const schemas = tools.map((t) => ({
      name: t.name,
      description: t.description,
      input_schema: { type: 'object', properties: Object.fromEntries(Object.entries(t.params).map(([k, v]) => [k, v === 'boolean' ? { type: 'boolean' } : { type: 'string', ...(v === 'date' ? { description: 'YYYY-MM-DD' } : {}) }])) },
    }));
    const messages: any[] = [{ role: 'user', content: question }];
    for (let round = 0; round < MAX_ROUNDS; round++) {
      let res: Response;
      try {
        res = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        signal: AbortSignal.timeout(20000),
        headers: { 'content-type': 'application/json', 'x-api-key': this.apiKey, 'anthropic-version': '2023-06-01' },
        body: JSON.stringify({ model: this.model, max_tokens: 1024, system, tools: schemas, messages }),
        });
      } catch {
        this.log.warn('chat llm request failed'); // network or timeout: never log error details (they could carry request data)
        return fallback;
      }
      if (!res.ok) {
        this.log.warn(`chat llm http ${res.status}`); // status only: never the body or the key
        return fallback;
      }
      let body: any;
      try { body = await res.json(); } catch { this.log.warn('chat llm bad response'); return fallback; }
      const uses = (body.content ?? []).filter((c: any) => c.type === 'tool_use');
      if (!uses.length) {
        const text = (body.content ?? []).filter((c: any) => c.type === 'text').map((c: any) => c.text).join('').trim();
        return text ? { text } : fallback;
      }
      if (uses.some((u: any) => !tools.some((t) => t.name === u.name))) return fallback;
      const results = [];
      for (const u of uses) {
        const tool = tools.find((t) => t.name === u.name)!;
        // A failing tool's message can carry DB hosts or data: the model only gets a fixed text.
        try { results.push({ type: 'tool_result', tool_use_id: u.id, content: JSON.stringify(await tool.run(u.input ?? {})) }); }
        catch { results.push({ type: 'tool_result', tool_use_id: u.id, content: 'Error: the report failed', is_error: true }); }
      }
      messages.push({ role: 'assistant', content: body.content }, { role: 'user', content: results });
    }
    return fallback;
  }
}
