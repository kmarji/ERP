import { Body, CanActivate, Controller, Patch, ExecutionContext, ForbiddenException, Get, Injectable, Module, NotFoundException, Param, Post, Put, UseGuards } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { timingSafeEqual } from 'node:crypto';
import { IsBoolean, IsEmail, IsIn, IsOptional, IsString, Matches, MinLength } from 'class-validator';
import { PrismaService } from '../../common/prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { currentTenantId } from '../../common/tenancy/tenant-context';
import { Public, Roles } from '../auth/auth.decorators';
import { TenancyService } from './tenancy.service';

class BootstrapDto {
  @IsString() name!: string;
  @Matches(/^[a-z0-9-]{2,40}$/) slug!: string;
  @IsEmail() ownerEmail!: string;
  @IsString() ownerName!: string;
  @IsString() @MinLength(10) ownerPassword!: string;
  @IsOptional() @IsString() legalEntityName?: string;
}

// Keep in step with scripts/gen-themes.mjs (the apps carry the colours; the server only stores the choice).
const THEME_IDS = ['teal', 'white', 'studio', 'ocean', 'indigo', 'violet', 'rose', 'saffron', 'forest', 'graphite'];
class ThemeDto {
  @IsOptional() @IsIn(THEME_IDS) theme?: string;
  @IsOptional() @IsIn(['sans', 'poppins', 'humanist', 'rounded', 'serif', 'mono']) font?: string;
  @IsOptional() @IsIn(['sm', 'md', 'lg', 'xl']) size?: string;
  @IsOptional() @IsIn(['classic', 'studio']) style?: string;
}
const LOOK_KEYS = ['theme', 'font', 'size', 'style'] as const;
const look = (settings: unknown) => ({ theme: 'teal', font: 'sans', size: 'md', style: 'classic', ...Object.fromEntries(LOOK_KEYS.filter((k) => (settings as any)?.[k]).map((k) => [k, (settings as any)[k]])) });

class LegalEntityDto {
  @IsString() name!: string;
  @IsOptional() @IsString() taxNumber?: string;
}

class LegalEntityPatchDto {
  @IsOptional() @IsString() name?: string;
  @IsOptional() @IsString() taxNumber?: string;
}

class BranchDto {
  @IsString() legalEntityId!: string;
  @IsString() code!: string;
  @IsString() name!: string;
}

class CostCenterDto {
  @IsString() code!: string;
  @IsString() name!: string;
  @IsOptional() @IsString() branchId?: string;
}

class StockLocationDto {
  @IsString() branchId!: string;
  @IsString() code!: string;
  @IsString() name!: string;
  @IsOptional() @IsBoolean() isSalesLocation?: boolean;
}

// Checked as a guard so a wrong token is rejected (403) before the body is even validated.
@Injectable()
class BootstrapTokenGuard implements CanActivate {
  constructor(private readonly config: ConfigService) {}

  canActivate(ctx: ExecutionContext): boolean {
    const expected = this.config.get<string>('BOOTSTRAP_TOKEN');
    const a = Buffer.from(String(ctx.switchToHttp().getRequest().headers['x-bootstrap-token'] ?? ''));
    const b = Buffer.from(expected ?? '');
    if (!expected || a.length !== b.length || !timingSafeEqual(a, b)) throw new ForbiddenException('Bootstrap not permitted');
    return true;
  }
}

@ApiTags('tenancy')
@Controller()
class TenancyController {
  constructor(
    private readonly svc: TenancyService,
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  // Platform-operator onboarding. Disabled unless BOOTSTRAP_TOKEN is configured.
  @Public()
  @UseGuards(BootstrapTokenGuard)
  @Post('tenants/bootstrap')
  bootstrap(@Body() dto: BootstrapDto) {
    return this.svc.bootstrap(dto);
  }

  // Brand theme for every app of the business. Public: the storefront and careers pages have no login.
  @Public() @Get('theme/:tenant')
  async theme(@Param('tenant') slug: string) {
    const t = await this.prisma.raw.tenant.findUnique({ where: { slug } });
    if (!t || !t.active) throw new NotFoundException('Not found');
    return look(t.settings);
  }

  @ApiBearerAuth() @Roles('OWNER') @Put('org/theme')
  async setTheme(@Body() dto: ThemeDto) {
    const id = currentTenantId();
    const t = await this.prisma.raw.tenant.findUniqueOrThrow({ where: { id } });
    const before = look(t.settings);
    const after = { ...before, ...Object.fromEntries(Object.entries(dto).filter(([, v]) => v)) };
    await this.prisma.raw.tenant.update({ where: { id }, data: { settings: { ...(t.settings as object), ...after } } });
    await this.audit.record({ action: 'tenant.theme_changed', entityType: 'Tenant', entityId: id, before, after });
    return after;
  }

  @ApiBearerAuth() @Get('org/legal-entities') legalEntities() {
    return this.prisma.db.legalEntity.findMany();
  }

  @ApiBearerAuth() @Roles('OWNER', 'FINANCE') @Post('org/legal-entities')
  async addLegalEntity(@Body() dto: LegalEntityDto) {
    const row = await this.prisma.db.legalEntity.create({ data: { tenantId: '', name: dto.name, taxNumber: dto.taxNumber ?? null } });
    await this.audit.record({ action: 'legal_entity.created', entityType: 'LegalEntity', entityId: row.id, after: row });
    return row;
  }

  @ApiBearerAuth() @Roles('OWNER', 'FINANCE') @Patch('org/legal-entities/:id')
  async patchLegalEntity(@Param('id') id: string, @Body() dto: LegalEntityPatchDto) {
    const before = await this.prisma.db.legalEntity.findFirst({ where: { id } });
    if (!before) throw new NotFoundException();
    await this.prisma.db.legalEntity.updateMany({ where: { id }, data: dto });
    await this.audit.record({ action: 'legal_entity.updated', entityType: 'LegalEntity', entityId: id, before, after: dto });
    return this.prisma.db.legalEntity.findFirstOrThrow({ where: { id } });
  }

  @ApiBearerAuth() @Get('org/branches') branches() {
    return this.prisma.db.branch.findMany({ orderBy: { code: 'asc' } });
  }

  @ApiBearerAuth() @Roles('OWNER', 'FINANCE') @Post('org/branches')
  async addBranch(@Body() dto: BranchDto) {
    const row = await this.prisma.db.branch.create({ data: { tenantId: '', ...dto } });
    await this.audit.record({ action: 'branch.created', entityType: 'Branch', entityId: row.id, after: row });
    return row;
  }

  @ApiBearerAuth() @Get('org/cost-centers') costCenters() {
    return this.prisma.db.costCenter.findMany();
  }

  @ApiBearerAuth() @Roles('OWNER', 'FINANCE') @Post('org/cost-centers')
  addCostCenter(@Body() dto: CostCenterDto) {
    return this.prisma.db.costCenter.create({ data: { tenantId: '', code: dto.code, name: dto.name, branchId: dto.branchId ?? null } });
  }

  @ApiBearerAuth() @Get('org/stock-locations') stockLocations() {
    return this.prisma.db.stockLocation.findMany();
  }

  @ApiBearerAuth() @Roles('OWNER', 'FINANCE', 'PROCUREMENT') @Post('org/stock-locations')
  addStockLocation(@Body() dto: StockLocationDto) {
    return this.prisma.db.stockLocation.create({ data: { tenantId: '', ...dto } });
  }
}

@Module({ controllers: [TenancyController], providers: [TenancyService, BootstrapTokenGuard], exports: [TenancyService] })
export class TenancyModule {}
