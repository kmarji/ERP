import { ConfigService } from '@nestjs/config';
import { ChatChannel, InboundMessage } from './channels/chat-channel';
import { ConsoleChannel } from './channels/console.channel';
import { chatChannels } from './chat-agent.module';
import { ChatAgentService, REPLIES } from './chat-agent.service';

const OWNER = { id: 'u1', tenantId: 't1', email: 'o@x', isSystem: false, roles: [{ key: 'OWNER', legalEntityId: null, branchId: null }], delegations: [] };

function make(signed = true) {
  const prisma: any = { raw: { chatSeenMessage: { create: jest.fn() } }, db: { auditEvent: { count: jest.fn().mockResolvedValue(0) } } };
  const links: any = { resolve: jest.fn().mockResolvedValue({ tenantId: 't1', user: OWNER }), redeem: jest.fn().mockResolvedValue(false) };
  const tools: any = { list: () => [], resolveRange: jest.fn() };
  const llm: any = { answer: jest.fn().mockResolvedValue({ text: 'answer' }) };
  const audit: any = { record: jest.fn().mockResolvedValue({}) };
  const channel = { name: signed ? 'whatsapp' : 'console', signed, verify: () => true, parse: () => [], send: jest.fn().mockResolvedValue(undefined) } as ChatChannel & { send: jest.Mock };
  const svc = new ChatAgentService(prisma, links, tools, llm, audit);
  const msg = (senderId: string, text: string): InboundMessage => ({ channel: channel.name, senderId, messageId: 'm', text });
  return { svc, prisma, links, llm, audit, channel, msg };
}

describe('ChatAgentService', () => {
  it('signed channels have no per-IP LINK cap: many senders behind one IP all reach redeem', async () => {
    const { svc, links, channel, msg } = make(true);
    for (let i = 0; i < 40; i++) await svc.handle(msg(`s${i}`, 'LINK AAAAAAAA'), channel, '1.2.3.4');
    expect(links.redeem).toHaveBeenCalledTimes(40);
  });

  it('unsigned channels keep a per-IP LINK cap; every channel keeps the per-sender cap', async () => {
    const c = make(false);
    for (let i = 0; i < 40; i++) await c.svc.handle(c.msg(`s${i}`, 'LINK AAAAAAAA'), c.channel, '1.2.3.4');
    expect(c.links.redeem).toHaveBeenCalledTimes(30);
    const s = make(true);
    for (let i = 0; i < 7; i++) await s.svc.handle(s.msg('same', 'LINK AAAAAAAA'), s.channel, '');
    expect(s.links.redeem).toHaveBeenCalledTimes(5);
    expect(s.channel.send.mock.calls.every(([, t]) => t === REPLIES.linkFailed)).toBe(true);
  });

  it('only the exact LINK <8 chars> shape takes the link path', async () => {
    const { svc, links, llm, channel, msg } = make();
    await svc.handle(msg('a', 'link between sales and stock?'), channel, '');
    expect(links.redeem).not.toHaveBeenCalled();
    expect(llm.answer).toHaveBeenCalled();
    expect(channel.send).toHaveBeenCalledWith('a', 'answer');
  });

  it('the throttle map has a hard size cap', async () => {
    const { svc, links, channel, msg } = make();
    links.resolve.mockResolvedValue(null);
    for (let i = 0; i < 10_050; i++) await svc.handle(msg(`x${i}`, 'hi'), channel, '');
    expect((svc as any).hits.size).toBeLessThanOrEqual(10_000);
  });

  it('a failing audit after a sent answer does not send a second reply', async () => {
    const { svc, audit, channel, msg } = make();
    audit.record.mockRejectedValue(new Error('db down'));
    await svc.handle(msg('a', 'sales today'), channel, '');
    expect(channel.send.mock.calls).toEqual([['a', 'answer']]);
  });

  it('any error replies with the fixed sorry text and never throws, even if sending fails', async () => {
    const a = make();
    a.links.resolve.mockRejectedValue(new Error('db down'));
    await a.svc.handle(a.msg('a', 'sales today'), a.channel, '');
    expect(a.channel.send.mock.calls).toEqual([['a', REPLIES.error]]);

    const b = make();
    b.llm.answer.mockRejectedValue(new Error('llm down'));
    b.channel.send.mockRejectedValue(new Error('send down'));
    await expect(b.svc.handle(b.msg('a', 'sales today'), b.channel, '')).resolves.toBeUndefined();
    expect(b.audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'chat.question', outcome: 'FAILURE' }));
  });
});

describe('chatChannels', () => {
  const env = process.env.NODE_ENV;
  const saved = process.env.CHAT_CHANNELS;
  afterEach(() => {
    process.env.NODE_ENV = env;
    if (saved === undefined) delete process.env.CHAT_CHANNELS; else process.env.CHAT_CHANNELS = saved;
  });

  it('registers no channel by default', () => {
    delete process.env.CHAT_CHANNELS;
    expect(chatChannels(new ConfigService({}), new ConsoleChannel()).size).toBe(0);
  });

  it('refuses the console channel in production', () => {
    process.env.NODE_ENV = 'production';
    expect(() => chatChannels(new ConfigService({ CHAT_CHANNELS: 'console' }), new ConsoleChannel())).toThrow(/console/);
    expect(chatChannels(new ConfigService({ CHAT_CHANNELS: 'whatsapp' }), new ConsoleChannel()).has('whatsapp')).toBe(true);
  });
});
