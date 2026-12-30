import { Injectable, NotFoundException, BadRequestException } from '@nestjs/common';
import { IsString, IsOptional, IsArray, IsBoolean, MaxLength, ArrayMinSize, ArrayMaxSize, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';
import { NotificationType } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { recordAudit } from '../common/utils/audit.util';
import { destination } from '../notifications/destinations';

// Milestone 4B - the laboratory enters one result per requested test; the buyer decides
// whether the seller may see the results (default: NOT shared). Prices never travel here.

export class ResultLineDto {
  @IsString() metricId: string;
  @IsString() @MaxLength(100) value: string;
  @IsOptional() @IsString() @MaxLength(300) remark?: string;
}
export class SaveResultsDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(40) @ValidateNested({ each: true }) @Type(() => ResultLineDto) results: ResultLineDto[];
}
export class ShareResultsDto { @IsBoolean() share: boolean; }

const WORKING = ['SAMPLE_COLLECTED', 'IN_PROGRESS'];

// True when every requested test has a result (used by report submission).
export function resultsComplete(request: { requestedMetrics?: any; results?: any }): boolean {
  const wanted: any[] = Array.isArray(request.requestedMetrics) ? request.requestedMetrics : [];
  const got: any[] = Array.isArray(request.results) ? request.results : [];
  return wanted.length > 0 && wanted.every((m) => got.some((r) => r.metricId === m.id && String(r.value ?? '').trim() !== ''));
}

// Checks the entered values against the requested tests and returns the rows that are stored (used by saves and corrections).
export function buildResultRows(wanted: any[], lines: ResultLineDto[]) {
  const seen = new Set<string>();
  return lines.map((x) => {
    const m = wanted.find((w) => w.id === x.metricId);
    if (!m) throw new BadRequestException('A result was given for a test that was not requested');
    if (seen.has(x.metricId)) throw new BadRequestException(`${m.name} appears twice`);
    seen.add(x.metricId);
    const value = String(x.value ?? '').trim();
    if (!value) throw new BadRequestException(`Enter a value for ${m.name}`);
    if (m.valueType === 'QUANTITATIVE' && !Number.isFinite(Number(value))) throw new BadRequestException(`${m.name} must be a number`);
    return { metricId: m.id, name: m.name, unit: m.unit ?? null, valueType: m.valueType ?? null, value, remark: x.remark?.trim() || null };
  });
}

@Injectable()
export class TestingResultsService {
  constructor(private readonly prisma: PrismaService, private readonly notifications: NotificationsService) {}

  private async labName(id: string) {
    const a: any = await this.prisma.testingAgencyProfile.findUnique({ where: { userId: id } });
    return a?.name ?? 'Laboratory';
  }
  private async event(requestId: string, status: string, actorId: string, role: string, name: string | null, comment: string, attachments?: any) {
    try { await this.prisma.testingStatusEvent.create({ data: { requestId, fromStatus: status, toStatus: status, actorId, actorRole: role, actorName: name, comment, attachments: attachments ?? undefined } }); } catch { /* best effort */ }
  }

  // Lab: save (or overwrite) the results while the sample is being tested. Can be done in several visits.
  async save(labId: string, id: string, dto: SaveResultsDto) {
    const r: any = await this.prisma.testingRequest.findUnique({ where: { id } });
    if (!r || r.agencyId !== labId || ['AWAITING_SELLER', 'SELLER_REJECTED'].includes(r.status)) throw new NotFoundException('Request not found');
    if (!Array.isArray(r.requestedMetrics)) throw new BadRequestException('This request pre-dates structured results. Use the report notes instead.');
    if (!WORKING.includes(r.status)) throw new BadRequestException('Results can be entered once the sample is collected and until the report is submitted');
    const wanted: any[] = r.requestedMetrics;
    const rows = buildResultRows(wanted, dto.results ?? []);
    const done = await this.prisma.testingRequest.updateMany({ where: { id, agencyId: labId, status: { in: WORKING as any } }, data: { results: rows, resultsSavedAt: new Date() } });
    if (!done.count) throw new BadRequestException('This request changed. Refresh and try again.');
    const lab = await this.labName(labId);
    await this.event(id, r.status, labId, 'LAB', lab, `Results saved (${rows.length} of ${wanted.length} tests)`);
    await recordAudit(this.prisma, labId, 'TESTING_RESULTS_SAVED', 'TestingRequest', id, { count: rows.length });
    return { id, results: rows, complete: resultsComplete({ requestedMetrics: wanted, results: rows }) };
  }

  // Buyer: opt in/out of sharing results with the seller. Allowed at any time; takes effect once completed.
  async setShare(buyerId: string, id: string, share: boolean) {
    const r: any = await this.prisma.testingRequest.findFirst({ where: { id, requesterId: buyerId } });
    if (!r) throw new NotFoundException('Request not found');
    if (!r.sellerId) throw new BadRequestException('This request has no seller to share with');
    if (['CANCELLED', 'SELLER_REJECTED', 'LAB_REJECTED'].includes(r.status)) throw new BadRequestException('This request is closed');
    if (!!r.shareResultsWithSeller === share) return { id, shareResultsWithSeller: share };
    await this.prisma.testingRequest.update({ where: { id }, data: { shareResultsWithSeller: share, resultsSharedAt: share ? new Date() : null } });
    try { await this.prisma.testingStatusEvent.create({ data: { requestId: id, fromStatus: r.status, toStatus: r.status, actorId: buyerId, actorRole: 'BUYER', comment: share ? 'Buyer chose to share the results with the seller' : 'Buyer stopped sharing the results with the seller', attachments: { visibleToSeller: true } } }); } catch { /* best effort */ }
    await recordAudit(this.prisma, buyerId, share ? 'TESTING_RESULTS_SHARED' : 'TESTING_RESULTS_UNSHARED', 'TestingRequest', id, {});
    if (share && r.status === 'COMPLETED') {
      await this.notifications.notify({ userId: r.sellerId, type: NotificationType.TESTING_UPDATE, title: 'Test results shared with you', body: 'The buyer shared the quality test results for your product.', data: destination('/seller', { tab: 'testing', entityType: 'testing', entityId: id }) });
    }
    return { id, shareResultsWithSeller: share };
  }
}
