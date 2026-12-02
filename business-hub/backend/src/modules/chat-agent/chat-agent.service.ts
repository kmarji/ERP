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
  unlinked: 'This number is not linked. Open Settings → Chat assistant in Business Hub.',
  linked: 'Linked. Ask me about sales, top items, stock or hours.',
  linkFailed: 'That code did not work. Create a new code in Business Hub and try again.',
  rateLimited: 'You have reached the hourly limit of questions. Please try again later.',
  error: 'Sorry, I could not get that report right now.',
};

const MINUTE = 60_000;
const QUESTIONS_PER_HOUR = 60;
const LINK_WINDOW = 10 * MINUTE;
const LINK_PER_SENDER = 5;
// WhatsApp traffic all arrives from Meta's servers, so the per-IP cap must be loose; the per-sender cap is the real brute-force bound.
const LINK_PER_IP = 30;
const MAX_TEXT = 1000;

@Injectable()
export class ChatAgentService {
  private readonly log = new Logger(ChatAgentService.name);
  // ponytail: in-memory, per process; move to Redis if the backend runs more than one instance.
  private readonly hits = new Map<string, number[]>();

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

  async handle(msg: InboundMessage, channel: ChatChannel, ip = ''): Promise<void> {
    const text = msg.text.trim().slice(0, MAX_TEXT);
    if (/^link(\s|$)/i.test(text)) return this.link(msg, channel, text, ip);
    const who = await this.links.resolve(msg.channel, msg.senderId);
    if (!who) {
      if (this.hit(`unlinked:${msg.channel}:${msg.senderId}`, 1, MINUTE)) await channel.send(msg.senderId, REPLIES.unlinked);
      return;
    }
    await runWithTenant(who.tenantId, () => this.answer(msg, channel, text), who.user);
  }

  // Every failure (throttled, malformed, wrong, expired, used, refused, error) gets the same reply.
  private async link(msg: InboundMessage, channel: ChatChannel, text: string, ip: string) {
    const bySender = this.hit(`link:${msg.channel}:${msg.senderId}`, LINK_PER_SENDER, LINK_WINDOW);
    const byIp = this.hit(`link-ip:${ip}`, LINK_PER_IP, LINK_WINDOW);
    const code = text.match(/^link\s+([a-z0-9]{8})$/i)?.[1];
    let ok = false;
    if (bySender && byIp && code) {
      ok = await this.links.redeem(msg.channel, msg.senderId, code).catch((e) => {
        this.log.error(`chat link failed: ${(e as Error).message}`);
        return false;
      });
    }
    await channel.send(msg.senderId, ok ? REPLIES.linked : REPLIES.linkFailed);
  }

  // Runs inside the linked owner's tenant context.
  private async answer(msg: InboundMessage, channel: ChatChannel, question: string) {
    const user = currentUser()!;
    const toolsCalled: { name: string; args: Record<string, unknown> }[] = [];
    const record = (outcome: string) =>
      this.audit.record({ action: 'chat.question', entityType: 'ChatLink', after: { channel: msg.channel, question, toolsCalled }, outcome });
    const asked = await this.prisma.db.auditEvent.count({
      where: { action: 'chat.question', actorId: user.id, outcome: { in: ['SUCCESS', 'FAILURE'] }, createdAt: { gte: new Date(Date.now() - 60 * MINUTE) } },
    });
    if (asked >= QUESTIONS_PER_HOUR) {
      await channel.send(msg.senderId, REPLIES.rateLimited);
      await record('DENIED');
      return;
    }
    try {
      const tools = this.tools.list().map((t) => ({ ...t, run: (args: Record<string, unknown>) => (toolsCalled.push({ name: t.name, args }), t.run(args)) }));
      const lang = /[؀-ۿ]/.test(question) ? 'ar' : 'en';
      const { text } = await this.llm.answer(question, tools, lang, (p) => this.tools.resolveRange(p));
      await channel.send(msg.senderId, text);
      await record('SUCCESS');
    } catch (e) {
      this.log.error(`chat answer failed: ${(e as Error).message}`);
      await channel.send(msg.senderId, REPLIES.error).catch(() => undefined);
      await record('FAILURE');
    }
  }

  // Sliding-window counter: true while key has at most max hits within windowMs (this hit included).
  private hit(key: string, max: number, windowMs: number): boolean {
    const now = Date.now();
    const recent = (this.hits.get(key) ?? []).filter((t) => now - t < windowMs).slice(-max);
    recent.push(now);
    this.hits.set(key, recent);
    if (this.hits.size > 10_000) for (const [k, v] of this.hits) if (now - v[v.length - 1] >= LINK_WINDOW) this.hits.delete(k);
    return recent.length <= max;
  }
}
