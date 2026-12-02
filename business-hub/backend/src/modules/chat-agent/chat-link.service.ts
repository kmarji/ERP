import { ForbiddenException, Injectable } from '@nestjs/common';
import { createHash, randomInt } from 'node:crypto';
import { PrismaService } from '../../common/prisma/prisma.service';
import { isOwner, RequestUser, runWithTenant } from '../../common/tenancy/tenant-context';
import { AuditService } from '../audit/audit.service';
import { loadRequestUser } from '../auth/request-user';

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0 O 1 I
const CODE_LEN = 8;
const CODE_TTL_MS = 10 * 60_000;

const hash = (code: string) => createHash('sha256').update(code.trim().toUpperCase()).digest('hex');

@Injectable()
export class ChatLinkService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  // Tenant context active.
  async createCode(userId: string): Promise<{ code: string; expiresAt: Date }> {
    const user = await loadRequestUser(this.prisma, { id: userId });
    if (!user || !isOwner(user)) throw new ForbiddenException('Only the owner can link a chat');
    const code = Array.from({ length: CODE_LEN }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
    const expiresAt = new Date(Date.now() + CODE_TTL_MS);
    await this.prisma.db.chatLinkCode.create({ data: { tenantId: '', userId, codeHash: hash(code), expiresAt } });
    return { code, expiresAt };
  }

  // No tenant context (public webhook, unknown sender): prisma.raw. Wrong, expired, used and refused are indistinguishable.
  async redeem(channel: string, senderId: string, code: string): Promise<boolean> {
    const row = await this.prisma.raw.chatLinkCode.findUnique({ where: { codeHash: hash(code) } });
    if (!row) return false;
    const key = { channel_senderId: { channel, senderId } };
    // An active link is never silently rebound: the owner must unlink first. Checked before burning the code.
    const existing = await this.prisma.raw.chatLink.findUnique({ where: key });
    const sameOwner = !!existing && existing.userId === row.userId && existing.tenantId === row.tenantId;
    if (existing && !existing.revokedAt && !sameOwner) return false;
    // Atomic claim: only one concurrent redeemer sees count === 1.
    const claimed = await this.prisma.raw.chatLinkCode.updateMany({
      where: { id: row.id, usedAt: null, expiresAt: { gt: new Date() } },
      data: { usedAt: new Date() },
    });
    if (claimed.count !== 1) return false;
    // v1 is owner-only: the issuer must still be an active owner now.
    const issuer = await runWithTenant(row.tenantId, () => loadRequestUser(this.prisma, { id: row.userId }));
    if (!issuer || !isOwner(issuer)) return false;
    let linkId: string;
    if (existing && !existing.revokedAt) {
      linkId = existing.id; // same user and tenant: idempotent, keep createdAt
    } else if (existing) {
      // Relink a revoked sender; the revokedAt guard stops two racing relinks both winning.
      const r = await this.prisma.raw.chatLink.updateMany({
        where: { channel, senderId, revokedAt: { not: null } },
        data: { tenantId: row.tenantId, userId: row.userId, revokedAt: null, createdAt: new Date() },
      });
      if (r.count !== 1) return false;
      linkId = existing.id;
    } else {
      try {
        linkId = (await this.prisma.raw.chatLink.create({ data: { tenantId: row.tenantId, userId: row.userId, channel, senderId } })).id;
      } catch (e: any) {
        if (e?.code === 'P2002') return false; // lost a race to another first link for this sender
        throw e;
      }
    }
    const after = { channel, ...(existing?.revokedAt ? { previousUserId: existing.userId, previousTenantId: existing.tenantId } : {}) };
    await runWithTenant(row.tenantId, () =>
      this.audit.record({ action: 'chat.linked', entityType: 'ChatLink', entityId: linkId, actorId: row.userId, after }),
    );
    return true;
  }

  async resolve(channel: string, senderId: string): Promise<{ tenantId: string; user: RequestUser } | null> {
    const link = await this.prisma.raw.chatLink.findUnique({ where: { channel_senderId: { channel, senderId } } });
    if (!link || link.revokedAt) return null;
    const user = await runWithTenant(link.tenantId, () => loadRequestUser(this.prisma, { id: link.userId }));
    return user && isOwner(user) ? { tenantId: link.tenantId, user } : null;
  }

  async list() {
    const links = await this.prisma.db.chatLink.findMany({ where: { revokedAt: null }, orderBy: { createdAt: 'desc' } });
    return links.map((l) => ({ id: l.id, channel: l.channel, senderMasked: `••••${l.senderId.slice(-3)}`, createdAt: l.createdAt }));
  }

  async revoke(id: string): Promise<void> {
    const r = await this.prisma.db.chatLink.updateMany({ where: { id, revokedAt: null }, data: { revokedAt: new Date() } });
    if (r.count === 1) await this.audit.record({ action: 'chat.unlinked', entityType: 'ChatLink', entityId: id });
  }
}
