import { INestApplication } from '@nestjs/common';
import { createHmac, randomUUID } from 'node:crypto';
import * as request from 'supertest';
import { PrismaService } from '../src/common/prisma/prisma.service';
import { ConsoleChannel } from '../src/modules/chat-agent/channels/console.channel';
import { LlmChatAdapter } from '../src/modules/chat-agent/llm-chat.adapter';
import { Http, auth, createApp, makeUser, newTenant } from './helpers';
import { PosWorld, posHelpers, setupPos } from './pos-fixtures';

const UNLINKED = "This number isn't linked yet. In ALFRED, open Settings → Ask Alfred to connect it.";
const LINKED = "Linked. I'm Alfred. Ask me about sales, top items, stock or hours.";
const LINK_FAILED = "That code didn't work. Create a new one in ALFRED and try again.";
const RATE_LIMITED = "You've reached the hourly limit for questions. Please try again a little later.";
const SORRY = "Sorry, I couldn't get that report just now. Please try again shortly.";

describe('M19 owner chat agent', () => {
  let app: INestApplication;
  let http: Http;
  let prisma: PrismaService;
  let w: PosWorld;
  let consoleCh: ConsoleChannel;

  // Sender ids are global (unique per channel), so each run uses fresh ones.
  const run = randomUUID().slice(0, 8);
  const [OWNER, OWNER2, OTHER, BRUTE, STRANGER] = ['owner-phone', 'owner2-cell', 'other-phone', 'brute', 'stranger'].map((n) => `${run}:${n}`);

  // One message in, the replies it produced out.
  const say = async (senderId: string, text: string, messageId = randomUUID()) => {
    const before = consoleCh.sent.length;
    await http.post('/chat/console').send({ senderId, messageId, text }).expect(200);
    return consoleCh.sent.slice(before).filter((m) => m.senderId === senderId).map((m) => m.text);
  };
  const newCode = async (token = w.T.token) => (await http.post('/chat/link-code').set(auth(token)).expect(201)).body.code as string;
  const questions = (actorId: string) => prisma.raw.auditEvent.findMany({ where: { tenantId: w.T.tenantId, action: 'chat.question', actorId }, orderBy: { createdAt: 'asc' } });

  beforeAll(async () => {
    ({ app, http, prisma } = await createApp());
    consoleCh = app.get(ConsoleChannel);
    w = await setupPos(http, 'm19');
  });
  afterAll(() => app.close());

  it('(f) only the owner can create a link code or see links', async () => {
    await http.post('/chat/link-code').set(auth(w.fin.token)).expect(403);
    await http.get('/chat/links').set(auth(w.manager.token)).expect(403);
    await http.post('/chat/link-code').expect(401);
  });

  it('(a) an unlinked sender gets the fixed reply only, at most once a minute', async () => {
    expect(await say(STRANGER, "show me today's sales")).toEqual([UNLINKED]);
    expect(await say(STRANGER, 'top items today')).toEqual([]);
  });

  it('(b) LINK <code> links the sender once; the code cannot be reused', async () => {
    const code = await newCode();
    expect(await say(OWNER, `LINK ${code}`)).toEqual([LINKED]);
    expect(await say(OTHER, `LINK ${code}`)).toEqual([LINK_FAILED]);
    expect(await say(OTHER, 'LINK nonsense-shape')).toEqual([UNLINKED]); // not the LINK shape: an ordinary message
    const links = (await http.get('/chat/links').set(auth(w.T.token)).expect(200)).body;
    expect(links).toEqual([expect.objectContaining({ channel: 'console', senderMasked: '••••one' })]);
  });

  it('(b) LINK attempts are throttled per sender, without burning the code', async () => {
    for (let i = 0; i < 5; i++) expect(await say(BRUTE, 'LINK AAAAAAAA')).toEqual([LINK_FAILED]);
    const code = await newCode();
    expect(await say(BRUTE, `LINK ${code}`)).toEqual([LINK_FAILED]); // throttled: redeem is not called
    expect(await say(`${run}:fresh`, `LINK ${code}`)).toEqual([LINKED]); // so the code was not burned
    const owner2 = await makeUser(http, w.T, 'owner2', 'OWNER');
    const code2 = await newCode(owner2.token);
    expect(await say(OWNER2, `LINK ${code2}`)).toEqual([LINKED]);
    expect(await say(OWNER2, 'sales today')).toEqual([expect.stringContaining('Sales ')]);
    // deactivating the user stops answers at once
    await prisma.raw.user.update({ where: { id: owner2.id }, data: { active: false } });
    expect(await say(OWNER2, 'sales today')).toEqual([UNLINKED]);
  });

  it('(c)(i) sales answer matches the sales report, and the question is audited', async () => {
    const { sellCash, lineCake, get } = posHelpers(http, w);
    await sellCash([lineCake(2)]);
    const report = await get('/pos/reports/sales');
    const [reply] = await say(OWNER, "show me today's sales");
    expect(reply).toContain(`total ${Number(report.total).toFixed(3)} JOD`);
    expect(reply).toContain(`${report.orders} orders`);
    const [ev] = (await questions(w.T.ownerId)).slice(-1);
    expect(ev.after).toMatchObject({ question: "show me today's sales", channel: 'console' });
    expect(JSON.stringify((ev.after as any).toolsCalled)).toContain('sales_summary');
    expect(ev.outcome).toBe('SUCCESS');
    // a question that merely starts with "link" is answered, not treated as a link attempt
    const [other] = await say(OWNER, 'link between sales and stock?');
    expect(other).toBeDefined();
    expect(other).not.toBe(LINK_FAILED);
  });

  it('(d) a repeated messageId is handled once', async () => {
    const id = randomUUID();
    const n = (await questions(w.T.ownerId)).length;
    expect(await say(OWNER, 'top items today', id)).toHaveLength(1);
    expect(await say(OWNER, 'top items today', id)).toHaveLength(0);
    expect(await questions(w.T.ownerId)).toHaveLength(n + 1);
  });

  it('(h) the 61st question in an hour gets the rate-limit reply', async () => {
    const have = (await questions(w.T.ownerId)).length;
    await prisma.raw.auditEvent.createMany({
      data: Array.from({ length: 60 - have }, () => ({ tenantId: w.T.tenantId, actorId: w.T.ownerId, actorType: 'USER', action: 'chat.question', entityType: 'ChatLink', outcome: 'SUCCESS' })),
    });
    expect(await say(OWNER, 'sales today')).toEqual([RATE_LIMITED]);
  });

  it('(h) concurrent questions are serialized per owner, so the hourly quota holds', async () => {
    const owner3 = await makeUser(http, w.T, 'owner3', 'OWNER');
    const sender = `${run}:owner3-cell`;
    expect(await say(sender, `LINK ${await newCode(owner3.token)}`)).toEqual([LINKED]);
    const have = (await questions(owner3.id)).length;
    await prisma.raw.auditEvent.createMany({
      data: Array.from({ length: 59 - have }, () => ({ tenantId: w.T.tenantId, actorId: owner3.id, actorType: 'USER', action: 'chat.question', entityType: 'ChatLink', outcome: 'SUCCESS' })),
    });
    const before = consoleCh.sent.length;
    const reqs = [1, 2, 3].map(() => http.post('/chat/console').send({ senderId: sender, messageId: randomUUID(), text: 'sales today' }));
    await Promise.all(reqs.map((r) => r.expect(200)));
    const replies = consoleCh.sent.slice(before).filter((m) => m.senderId === sender).map((m) => m.text);
    expect(replies.filter((t) => t === RATE_LIMITED)).toHaveLength(2);
    expect(replies.filter((t) => t.startsWith('Sales '))).toHaveLength(1);
  });

  it('(e) revoking the link stops answers', async () => {
    const link = (await http.get('/chat/links').set(auth(w.T.token)).expect(200)).body.find((l: any) => l.senderMasked === '••••one');
    await http.delete(`/chat/links/${link.id}`).set(auth(w.T.token)).expect(200);
    expect(await say(OWNER, 'sales today')).toEqual([UNLINKED]);
  });

  it('(g) unknown or disabled channels are 404; the console has no handshake', async () => {
    await http.post('/chat/whatsapp').send({}).expect(404);
    await http.get('/chat/whatsapp').query({ 'hub.mode': 'subscribe' }).expect(404);
    await http.post('/chat/telegram').send({}).expect(404);
    await http.get('/chat/console').expect(404);
    const ch = (await http.get('/chat/channels').set(auth(w.T.token)).expect(200)).body;
    expect(ch.channels).toEqual(['console']);
  });

  describe('(g) WhatsApp enabled', () => {
    let app2: INestApplication;
    let http2: Http;
    const saved = { ...process.env };
    beforeAll(async () => {
      Object.assign(process.env, { CHAT_CHANNELS: 'console,whatsapp', WHATSAPP_APP_SECRET: 'sek', WHATSAPP_VERIFY_TOKEN: 'vt', WHATSAPP_DISPLAY_NUMBER: '+962700000000' });
      ({ app: app2 } = await createApp());
      http2 = request(app2.getHttpServer());
    });
    afterAll(async () => {
      process.env = saved;
      await app2.close();
    });

    it('answers the handshake as text/plain and rejects a bad token', async () => {
      const ok = await http2.get('/chat/whatsapp').query({ 'hub.mode': 'subscribe', 'hub.verify_token': 'vt', 'hub.challenge': 'c123' }).expect(200);
      expect(ok.text).toBe('c123');
      expect(ok.headers['content-type']).toMatch(/text\/plain/);
      await http2.get('/chat/whatsapp').query({ 'hub.mode': 'subscribe', 'hub.verify_token': 'no', 'hub.challenge': 'c123' }).expect(403);
    });

    it('rejects a bad signature before recording the message, and accepts a good one', async () => {
      const wamid = `wamid.${randomUUID()}`;
      const msgBody = JSON.stringify({ entry: [{ changes: [{ value: { messages: [{ from: '962790000000', id: wamid, type: 'text', text: { body: 'hi' } }] } }] }] });
      await http2.post('/chat/whatsapp').set('Content-Type', 'application/json').set('X-Hub-Signature-256', 'sha256=00').send(msgBody).expect(401);
      expect(await prisma.raw.chatSeenMessage.count({ where: { messageId: wamid } })).toBe(0);

      const body = JSON.stringify({ entry: [{ changes: [{ value: { statuses: [{ id: 'x' }] } }] }] });
      const sig = 'sha256=' + createHmac('sha256', 'sek').update(body).digest('hex');
      await http2.post('/chat/whatsapp').set('Content-Type', 'application/json').set('X-Hub-Signature-256', 'sha256=00').send(body).expect(401);
      await http2.post('/chat/whatsapp').set('Content-Type', 'application/json').send(body).expect(401);
      await http2.post('/chat/whatsapp').set('Content-Type', 'application/json').set('X-Hub-Signature-256', sig).send(body).expect(200);
    });

    it('lists both channels and the display number', async () => {
      const token = (await http2.post('/auth/login').send({ tenant: w.T.slug, email: `owner@${w.T.slug}.test`, password: 'correct-horse-battery' })).body.accessToken;
      const ch = (await http2.get('/chat/channels').set(auth(token)).expect(200)).body;
      expect(ch).toEqual({ channels: ['console', 'whatsapp'], contact: { whatsapp: '+962700000000' } });
    });
  });
});

describe('M19 chat agent: console is opt-in', () => {
  it('registers no channel when CHAT_CHANNELS is unset', async () => {
    const saved = process.env.CHAT_CHANNELS;
    delete process.env.CHAT_CHANNELS;
    const { app } = await createApp();
    process.env.CHAT_CHANNELS = saved;
    try {
      await request(app.getHttpServer()).post('/chat/console').send({ senderId: 'x', messageId: randomUUID(), text: 'hi' }).expect(404);
    } finally {
      await app.close();
    }
  });
});

describe('M19 chat agent: errors get the fixed reply', () => {
  it('an LLM failure replies with the sorry text and audits FAILURE', async () => {
    const { app, http, prisma } = await createApp((b) => b.overrideProvider(LlmChatAdapter).useValue({ answer: async () => { throw new Error('llm down'); } }));
    try {
      const T = await newTenant(http, 'm19err');
      const ch = app.get(ConsoleChannel);
      const sender = `err:${randomUUID().slice(0, 8)}`;
      const code = (await http.post('/chat/link-code').set(auth(T.token)).expect(201)).body.code;
      await http.post('/chat/console').send({ senderId: sender, messageId: randomUUID(), text: `LINK ${code}` }).expect(200);
      await http.post('/chat/console').send({ senderId: sender, messageId: randomUUID(), text: 'sales today' }).expect(200);
      expect(ch.sent.filter((m) => m.senderId === sender).map((m) => m.text)).toEqual([LINKED, SORRY]);
      const [ev] = await prisma.raw.auditEvent.findMany({ where: { tenantId: T.tenantId, action: 'chat.question' } });
      expect(ev).toMatchObject({ outcome: 'FAILURE', actorId: T.ownerId });
      expect(ev.after).toMatchObject({ question: 'sales today' });
    } finally {
      await app.close();
    }
  });
});
