import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../common/prisma/prisma.service';
import { currentUser, runWithTenant } from '../../common/tenancy/tenant-context';
import { AuditService } from '../audit/audit.service';
import { ChatChannel, InboundMessage } from './channels/chat-channel';
import { ChatLinkService } from './chat-link.service';
import { LlmChatAdapter } from './llm-chat.adapter';
import { ReportTools } from './report-tools';

export const REPLIES = {
  unlinked: { en: "This number isn't linked yet. In ALFRED, open Settings → Ask Alfred to connect it.", ar: 'هذا الرقم غير مرتبط بعد. في ALFRED، افتح الإعدادات ← اسأل ألفرد لربطه.' },
  linked: { en: "Linked. I'm Alfred. Ask me about sales, top items, stock or hours.", ar: 'تم الربط. أنا ألفرد. اسألني عن المبيعات أو الأصناف الأكثر مبيعًا أو المخزون أو ساعات العمل.' },
  linkFailed: { en: "That code didn't work. Create a new one in ALFRED and try again.", ar: 'لم يعمل هذا الرمز. أنشئ رمزًا جديدًا في ALFRED وحاول مرة أخرى.' },
  rateLimited: { en: "You've reached the hourly limit for questions. Please try again a little later.", ar: 'لقد بلغت الحد الأقصى للأسئلة في الساعة. يرجى المحاولة بعد قليل.' },
  error: { en: "Sorry, I couldn't get that report just now. Please try again shortly.", ar: 'عذرًا، تعذّر عليّ الحصول على هذا التقرير الآن. يرجى المحاولة بعد قليل.' },
};
type Lang = 'en' | 'ar';
type Say = (key: keyof typeof REPLIES) => Promise<boolean>;
// Arabic script anywhere in the message => Arabic replies.
const langOf = (text: string): Lang => (/[\u0600-\u06FF]/.test(text) ? 'ar' : 'en');

const MINUTE = 60_000;
const QUESTIONS_PER_HOUR = 60;
const LINK_WINDOW = 10 * MINUTE;
const LINK_PER_SENDER = 5;
// Only for unsigned channels: signed traffic (WhatsApp) all arrives from the provider's IPs, where a per-IP cap would be global.
const LINK_PER_IP = 30;
const LINK_SHAPE = /^link\s+([a-z0-9]{8})$/i;
const MAX_TEXT = 1000;
const MAX_KEYS = 10_000;

type Reply = (text: string) => Promise<boolean>;

@Injectable()
export class ChatAgentService {
  private readonly log = new Logger(ChatAgentService.name);
  // ponytail: in-memory, per process; move to Redis if the backend runs more than one instance.
  private readonly hits = new Map<string, number[]>();
  // Tail of each owner's processing chain: one question at a time per owner keeps count -> answer -> audit atomic.
  private readonly chains = new Map<string, Promise<void>>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly links: ChatLinkService,
    private readonly tools: ReportTools,
    private readonly llm: LlmChatAdapter,
    private readonly audit: AuditService,
  ) {}

  /** Records the message id; false when this message was already handled (providers retry). */
  async claim(msg: InboundMessage): Promise<boolean> {
    try {
      await this.prisma.raw.chatSeenMessage.create({ data: { channel: msg.channel, messageId: msg.messageId } });
      return true;
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') return false;
      throw e;
    }
  }

  /** Never throws. At most one reply per message; any unexpected error gets the fixed sorry text. */
  async handle(msg: InboundMessage, channel: ChatChannel, ip = ''): Promise<void> {
    let replied = false;
    const reply: Reply = async (text) => {
      replied = true;
      try {
        await channel.send(msg.senderId, text);
        return true;
      } catch (e) {
        this.log.error(`chat reply failed: ${(e as Error).message}`);
        return false;
      }
    };
    const lang = langOf(msg.text);
    const say: Say = (key) => reply(REPLIES[key][lang]);
    try {
      const text = msg.text.trim().slice(0, MAX_TEXT);
      const code = text.match(LINK_SHAPE)?.[1];
      if (code) return await this.link(msg, channel, code, ip, say);
      const who = await this.links.resolve(msg.channel, msg.senderId);
      if (!who) {
        if (this.hit(`unlinked:${msg.channel}:${msg.senderId}`, 1, MINUTE)) await say('unlinked');
        return;
      }
      await this.serial(who.user.id, () => runWithTenant(who.tenantId, () => this.answer(msg, text, lang, reply, say), who.user));
    } catch (e) {
      this.log.error(`chat message failed: ${(e as Error).message}`);
      if (!replied) await say('error');
    }
  }

  // Every failure (throttled, wrong, expired, used, refused, error) gets the same reply.
  private async link(msg: InboundMessage, channel: ChatChannel, code: string, ip: string, say: Say) {
    const bySender = this.hit(`link:${msg.channel}:${msg.senderId}`, LINK_PER_SENDER, LINK_WINDOW);
    const byIp = channel.signed || this.hit(`link-ip:${msg.channel}:${ip}`, LINK_PER_IP, LINK_WINDOW);
    let ok = false;
    if (bySender && byIp) {
      ok = await this.links.redeem(msg.channel, msg.senderId, code).catch((e) => {
        this.log.error(`chat link failed: ${(e as Error).message}`);
        return false;
      });
    }
    await say(ok ? 'linked' : 'linkFailed');
  }

  // Runs inside the linked owner's tenant context, serialized per owner.
  private async answer(msg: InboundMessage, question: string, lang: Lang, reply: Reply, say: Say) {
    const user = currentUser()!;
    const toolsCalled: { name: string; args: Record<string, unknown> }[] = [];
    const record = (outcome: string) =>
      this.audit.record({ action: 'chat.question', entityType: 'ChatLink', after: { channel: msg.channel, question, toolsCalled }, outcome });
    const asked = await this.prisma.db.auditEvent.count({
      where: { action: 'chat.question', actorId: user.id, outcome: { in: ['SUCCESS', 'FAILURE'] }, createdAt: { gte: new Date(Date.now() - 60 * MINUTE) } },
    });
    if (asked >= QUESTIONS_PER_HOUR) {
      await say('rateLimited');
      await record('DENIED');
      return;
    }
    let text = REPLIES.error[lang];
    let outcome = 'FAILURE';
    try {
      const tools = this.tools.list().map((t) => ({ ...t, run: (args: Record<string, unknown>) => (toolsCalled.push({ name: t.name, args }), t.run(args)) }));
      const r = await this.llm.answer(question, tools, lang, (p) => this.tools.resolveRange(p));
      text = r.text;
      outcome = r.fallback ? 'FAILURE' : 'SUCCESS'; // the model was unreachable or broken: still reply, but do not record success
    } catch (e) {
      this.log.error(`chat answer failed: ${(e as Error).message}`);
    }
    const sent = await reply(text);
    await record(sent ? outcome : 'FAILURE');
  }

  private serial(key: string, fn: () => Promise<void>): Promise<void> {
    const run = (this.chains.get(key) ?? Promise.resolve()).then(fn);
    const tail = run.catch(() => undefined);
    this.chains.set(key, tail);
    void tail.then(() => {
      if (this.chains.get(key) === tail) this.chains.delete(key);
    });
    return run;
  }

  // Sliding-window counter: true while key has at most max hits within windowMs (this hit included).
  // Map order is recency order (delete + set), so at the cap the least recently hit key is evicted in O(1).
  private hit(key: string, max: number, windowMs: number): boolean {
    const now = Date.now();
    const recent = (this.hits.get(key) ?? []).filter((t) => now - t < windowMs).slice(-max);
    recent.push(now);
    this.hits.delete(key);
    this.hits.set(key, recent);
    if (this.hits.size > MAX_KEYS) this.hits.delete(this.hits.keys().next().value!);
    return recent.length <= max;
  }
}
