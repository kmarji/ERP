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

  // No tenant context (public webhook, unknown sender): prisma.raw. Wrong, expired and used are indistinguishable.
  async redeem(channel: string, senderId: string, code: string): Promise<boolean> {
    const codeHash = hash(code);
    const row = await this.prisma.raw.chatLinkCode.findUnique({ where: { codeHash } });
    if (!row) return false;
    // Atomic claim: only one concurrent redeemer sees count === 1.
    const claimed = await this.prisma.raw.chatLinkCode.updateMany({
      where: { id: row.id, usedAt: null, expiresAt: { gt: new Date() } },
      data: { usedAt: new Date() },
    });
    if (claimed.count !== 1) return false;
    const link = await this.prisma.raw.chatLink.upsert({
      where: { channel_senderId: { channel, senderId } },
      create: { tenantId: row.tenantId, userId: row.userId, channel, senderId },
      update: { tenantId: row.tenantId, userId: row.userId, revokedAt: null, createdAt: new Date() },
    });
    await runWithTenant(row.tenantId, () =>
      this.audit.record({ action: 'chat.linked', entityType: 'ChatLink', entityId: link.id, actorId: row.userId, after: { channel } }),
    );
    return true;
  }

  async resolve(channel: string, senderId: string): Promise<{ tenantId: string; user: RequestUser } | null> {
    const link = await this.prisma.raw.chatLink.findUnique({ where: { channel_senderId: { channel, senderId } } });
    if (!link || link.revokedAt) return null;
    const user = await runWithTenant(link.tenantId, () => loadRequestUser(this.prisma, { id: link.userId }));
    return user ? { tenantId: link.tenantId, user } : null;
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
