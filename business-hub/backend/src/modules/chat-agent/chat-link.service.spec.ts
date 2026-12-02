import { ForbiddenException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { ChatLinkService } from './chat-link.service';
import * as reqUser from '../auth/request-user';

const OWNER = { id: 'u1', tenantId: 't1', email: 'o@x', isSystem: false, roles: [{ key: 'OWNER', legalEntityId: null, branchId: null }], delegations: [] };

// In-memory stand-in for the three Prisma calls the service makes per table.
function make() {
  const codes: any[] = [];
  const links: any[] = [];
  const audits: any[] = [];
  const codeApi = {
    create: jest.fn(async ({ data }: any) => { const r = { id: `c${codes.length}`, usedAt: null, ...data, tenantId: 't1' }; codes.push(r); return r; }),
    findUnique: jest.fn(async ({ where }: any) => codes.find((c) => c.codeHash === where.codeHash) ?? null),
    updateMany: jest.fn(async ({ where, data }: any) => {
      const hit = codes.filter((c) => c.id === where.id && c.usedAt === null && c.expiresAt > where.expiresAt.gt);
      hit.forEach((c) => Object.assign(c, data));
      return { count: hit.length };
    }),
  };
  const linkApi = {
    upsert: jest.fn(async ({ where, create, update }: any) => {
      const k = where.channel_senderId;
      const ex = links.find((l) => l.channel === k.channel && l.senderId === k.senderId);
      if (ex) return Object.assign(ex, update);
      const r = { id: `l${links.length}`, createdAt: new Date(), revokedAt: null, ...create }; links.push(r); return r;
    }),
    findUnique: jest.fn(async ({ where }: any) => links.find((l) => l.channel === where.channel_senderId.channel && l.senderId === where.channel_senderId.senderId) ?? null),
    findMany: jest.fn(async () => links.filter((l) => l.revokedAt === null)),
    updateMany: jest.fn(async ({ where, data }: any) => {
      const hit = links.filter((l) => l.id === where.id && l.revokedAt === null);
      hit.forEach((l) => Object.assign(l, data));
      return { count: hit.length };
    }),
  };
  const prisma = { db: { chatLinkCode: codeApi, chatLink: linkApi }, raw: { chatLinkCode: codeApi, chatLink: linkApi } };
  const audit = { record: jest.fn(async (e: any) => { audits.push(e); }) };
  return { svc: new ChatLinkService(prisma as any, audit as any), codes, links, audits, audit };
}

describe('ChatLinkService', () => {
  let loadUser: jest.SpyInstance;
  beforeEach(() => { loadUser = jest.spyOn(reqUser, 'loadRequestUser').mockResolvedValue(OWNER as any); });
  afterEach(() => jest.restoreAllMocks());

  it('creates an 8 char code from the safe alphabet and stores only its SHA-256 hash', async () => {
    const { svc, codes } = make();
    const { code, expiresAt } = await svc.createCode('u1');
    expect(code).toMatch(/^[A-HJ-NP-Z2-9]{8}$/);
    expect(codes[0].codeHash).toBe(createHash('sha256').update(code).digest('hex'));
    expect(JSON.stringify(codes)).not.toContain(code);
    expect(expiresAt.getTime() - Date.now()).toBeGreaterThan(9 * 60_000);
    expect(expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(10 * 60_000);
  });

  it('refuses a non-owner and an unknown user', async () => {
    const { svc } = make();
    loadUser.mockResolvedValueOnce({ ...OWNER, roles: [{ key: 'FINANCE', legalEntityId: null, branchId: null }] } as any);
    await expect(svc.createCode('u1')).rejects.toBeInstanceOf(ForbiddenException);
    loadUser.mockResolvedValueOnce(null);
    await expect(svc.createCode('u1')).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('redeems once, then false on reuse, and audits the link', async () => {
    const { svc, links, audit } = make();
    const { code } = await svc.createCode('u1');
    expect(await svc.redeem('WHATSAPP', '962791234567', code)).toBe(true);
    expect(links[0]).toMatchObject({ tenantId: 't1', userId: 'u1', channel: 'WHATSAPP', senderId: '962791234567' });
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'chat.linked', entityType: 'ChatLink' }));
    expect(await svc.redeem('WHATSAPP', '962790000000', code)).toBe(false);
  });

  it('accepts lower case and surrounding whitespace', async () => {
    const { svc } = make();
    const { code } = await svc.createCode('u1');
    expect(await svc.redeem('WHATSAPP', 's', ` ${code.toLowerCase()} `)).toBe(true);
  });

  it('returns false for an expired or unknown code', async () => {
    const { svc, codes } = make();
    const { code } = await svc.createCode('u1');
    codes[0].expiresAt = new Date(Date.now() - 1000);
    expect(await svc.redeem('WHATSAPP', 's', code)).toBe(false);
    expect(await svc.redeem('WHATSAPP', 's', 'ZZZZZZZZ')).toBe(false);
  });

  it('only one of two concurrent redeems wins', async () => {
    const { svc } = make();
    const { code } = await svc.createCode('u1');
    const r = await Promise.all([svc.redeem('WHATSAPP', 'a', code), svc.redeem('WHATSAPP', 'b', code)]);
    expect(r.filter(Boolean)).toHaveLength(1);
  });

  it('resolves a linked sender, null for unknown, revoked or inactive user', async () => {
    const { svc, links, audits } = make();
    expect(await svc.resolve('WHATSAPP', 's')).toBeNull();
    const { code } = await svc.createCode('u1');
    await svc.redeem('WHATSAPP', 's', code);
    expect(await svc.resolve('WHATSAPP', 's')).toEqual({ tenantId: 't1', user: OWNER });
    loadUser.mockResolvedValueOnce(null);
    expect(await svc.resolve('WHATSAPP', 's')).toBeNull();
    await svc.revoke(links[0].id);
    expect(audits.map((a) => a.action)).toContain('chat.unlinked');
    expect(await svc.resolve('WHATSAPP', 's')).toBeNull();
  });

  it('lists active links with the sender masked, and relinking a revoked sender works', async () => {
    const { svc, links } = make();
    const { code } = await svc.createCode('u1');
    await svc.redeem('WHATSAPP', '962791234567', code);
    expect((await svc.list())[0]).toMatchObject({ channel: 'WHATSAPP', senderMasked: '••••567' });
    await svc.revoke(links[0].id);
    expect(await svc.list()).toEqual([]);
    const again = await svc.createCode('u1');
    expect(await svc.redeem('WHATSAPP', '962791234567', again.code)).toBe(true);
    expect(links).toHaveLength(1);
    expect(await svc.resolve('WHATSAPP', '962791234567')).not.toBeNull();
  });
});
