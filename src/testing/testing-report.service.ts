import { Injectable, NotFoundException, BadRequestException, ConflictException } from '@nestjs/common';
import { IsString, IsOptional, IsArray, IsBoolean, IsInt, Min, MaxLength, ArrayMaxSize, ValidateNested, validate } from 'class-validator';
import { Type, plainToInstance } from 'class-transformer';
import { NotificationType, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { StorageService } from '../common/storage/storage.service';
import { recordAudit } from '../common/utils/audit.util';
import { destination } from '../notifications/destinations';
import { ResultLineDto, buildResultRows, resultsComplete } from './testing-results.service';

// Lab improvements M2 - submitted reports are permanent.
//
//   submit   -> version 1 in `testing_reports` (written by TestingService.submitReport)
//   correct  -> version 2, 3 ... with a reason; earlier versions are never touched
//
// The table refuses UPDATE and DELETE (database trigger). The columns on `testing_requests` keep mirroring the
// LATEST version, so every screen that reads them (seller view, order details) keeps working unchanged.

export class AmendReportDto {
  @IsInt() @Min(1) baseVersion: number;                 // the version being corrected; stops double and concurrent corrections
  @IsString() @MaxLength(500) reason: string;
  @IsOptional() @IsArray() @ArrayMaxSize(40) @ValidateNested({ each: true }) @Type(() => ResultLineDto) results?: ResultLineDto[];
  @IsOptional() @IsString() @MaxLength(5000) notes?: string;
  @IsOptional() @IsString() @MaxLength(2000) reportUrl?: string;
  @IsOptional() @IsBoolean() keepFile?: boolean;        // carry the current file forward when no new one is attached
}
// Sent as multipart so the new file and its details arrive together: `data` is the JSON of AmendReportDto.
export class AmendReportFormDto { @IsString() @MaxLength(50_000) data: string; }

export function assertWebLink(url?: string | null) {
  if (url?.trim() && !/^https?:\/\/\S+$/i.test(url.trim())) throw new BadRequestException('The report link must start with http:// or https://');
}

// Everything the report said and who issued it, copied so later edits to the request or the lab profile cannot change it.
export function reportSnapshot(r: any, lab: any) {
  return {
    requestId: r.id, labId: r.agencyId, labName: lab?.name ?? null, labCity: lab?.city ?? null, labProvince: lab?.province ?? null,
    labAccreditations: lab?.accreditations ?? [],
    results: r.results ?? undefined, reportData: r.reportData ?? undefined, reportUrl: r.reportUrl ?? null,
    fileKey: r.reportFileKey ?? null, fileName: r.reportFileName ?? null, submittedAt: r.completedAt ?? new Date(),
  };
}

const PRE_LAB = ['AWAITING_SELLER', 'SELLER_REJECTED'];

@Injectable()
export class TestingReportService {
  constructor(private readonly prisma: PrismaService, private readonly notifications: NotificationsService, private readonly storage: StorageService) {}

  private lab(id: string): Promise<any> { return this.prisma.testingAgencyProfile.findUnique({ where: { userId: id } }); }

  // Newest first. A request completed by the previous release while this one was starting has no row yet: its live
  // columns ARE version 1, so it is shown (and preserved on the first correction) rather than reported as missing.
  private async versions(r: any): Promise<any[]> {
    if (r.status !== 'COMPLETED') return [];
    const rows: any[] = await this.prisma.testingReport.findMany({ where: { requestId: r.id }, orderBy: { version: 'desc' } });
    return rows.length ? rows : [{ version: 1, amendmentReason: null, ...reportSnapshot(r, await this.lab(r.agencyId)) }];
  }

  // Requester, the issuing laboratory and staff. Everyone else, the seller included, gets the same 404 as "no such
  // request": the seller only ever receives the latest results the buyer chose to share (seller view + report-file).
  private async load(requestId: string, userId: string, role: string) {
    const r: any = await this.prisma.testingRequest.findUnique({ where: { id: requestId } });
    const staff = role === 'ADMIN' || role === 'MODERATOR';
    if (!r || !(staff || r.requesterId === userId || (r.agencyId === userId && !PRE_LAB.includes(r.status)))) throw new NotFoundException('Request not found');
    return r;
  }

  async list(requestId: string, userId: string, role: string) {
    const rows = await this.versions(await this.load(requestId, userId, role));
    return rows.map((v, i) => ({
      version: v.version, isCurrent: i === 0, amendmentReason: v.amendmentReason ?? null, submittedAt: v.submittedAt,
      results: v.results ?? [], notes: v.reportData?.notes ?? null, reportUrl: v.reportUrl ?? null,
      hasFile: !!v.fileKey, fileName: v.fileKey ? v.fileName || 'report' : null,
      lab: { name: v.labName ?? null, city: v.labCity ?? null, province: v.labProvince ?? null, accreditations: v.labAccreditations ?? [] },
    }));
  }

  async file(requestId: string, version: number, userId: string, role: string) {
    const v = (await this.versions(await this.load(requestId, userId, role))).find((x) => x.version === version);
    if (!v?.fileKey) throw new NotFoundException('No report file found');
    return { url: await this.storage.getPresignedUrl(v.fileKey, 600), fileName: v.fileName || 'report' };
  }

  async amend(labId: string, id: string, form: AmendReportFormDto, file?: { filename?: string; originalname?: string }) {
    try {
      return await this.saveAmendment(labId, id, await this.parse(form), file);
    } catch (err) {
      // The upload is stored before the rules run. Nothing refers to it when the correction is refused, so remove it.
      if (file?.filename) await this.storage.deleteObject(file.filename).catch(() => undefined);
      throw err;
    }
  }

  private async parse(form: AmendReportFormDto): Promise<AmendReportDto> {
    let raw: any;
    try { raw = JSON.parse(form?.data); } catch { throw new BadRequestException('The correction could not be read'); }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new BadRequestException('The correction could not be read');
    const dto = plainToInstance(AmendReportDto, raw);
    const errors = await validate(dto, { whitelist: true });
    if (errors.length) throw new BadRequestException(Object.values(errors[0].constraints ?? {})[0] ?? 'Check the results you entered');
    return dto;
  }

  private async saveAmendment(labId: string, id: string, dto: AmendReportDto, file?: { filename?: string; originalname?: string }) {
    const r: any = await this.prisma.testingRequest.findUnique({ where: { id } });
    if (!r || r.agencyId !== labId || PRE_LAB.includes(r.status)) throw new NotFoundException('Request not found');
    if (r.status !== 'COMPLETED') throw new BadRequestException('Only a submitted report can be corrected. Submit the report first.');
    const reason = dto.reason.trim();
    if (reason.length < 3) throw new BadRequestException('Give the reason for this correction');
    assertWebLink(dto.reportUrl);

    const structured = Array.isArray(r.requestedMetrics);
    const results = structured ? buildResultRows(r.requestedMetrics, dto.results ?? []) : null;
    if (structured && !resultsComplete({ requestedMetrics: r.requestedMetrics, results })) throw new BadRequestException('Enter a result for every requested test');
    const notes = dto.notes?.trim() || null; const reportUrl = dto.reportUrl?.trim() || null;
    const lab = await this.lab(labId);

    const version = await this.prisma.$transaction(async (tx: any) => {
      await tx.$queryRaw`SELECT "id" FROM "testing_requests" WHERE "id" = ${id} FOR UPDATE`;
      const live = await tx.testingRequest.findUnique({ where: { id } });
      let last = await tx.testingReport.findFirst({ where: { requestId: id }, orderBy: { version: 'desc' } });
      if (!last) last = await tx.testingReport.create({ data: { version: 1, ...reportSnapshot(live, lab) } });
      if (last.version !== dto.baseVersion) throw new ConflictException(`This report was already corrected (version ${last.version}). Close this window and review the latest version.`);

      const fileKey = file?.filename ?? (dto.keepFile ? last.fileKey : null);
      const fileName = file?.filename ? file.originalname || 'report' : dto.keepFile ? last.fileName : null;
      if (!structured && !fileKey && !reportUrl && !notes) throw new BadRequestException('Attach the corrected file, or enter a link or notes');
      const next = { results, reportData: notes ? { notes } : null, reportUrl, reportFileKey: fileKey, reportFileName: fileName };
      const v = last.version + 1;
      await tx.testingReport.create({ data: { version: v, amendmentReason: reason, ...reportSnapshot({ ...next, id, agencyId: labId, completedAt: new Date() }, lab) } });
      await tx.testingRequest.update({
        where: { id },
        data: { reportUrl, reportFileKey: fileKey, reportFileName: fileName, results: results ?? Prisma.DbNull, reportData: next.reportData ?? Prisma.DbNull },
      });
      return v;
    });

    try {
      await this.prisma.testingStatusEvent.create({ data: { requestId: id, fromStatus: 'COMPLETED', toStatus: 'COMPLETED', actorId: labId, actorRole: 'LAB', actorName: lab?.name ?? null, comment: `Corrected report submitted (version ${version}): ${reason}` } });
    } catch { /* history is best effort */ }
    await recordAudit(this.prisma, labId, 'TESTING_REPORT_AMENDED', 'TestingRequest', id, { version });
    await this.notifications.notify({
      userId: r.requesterId, type: NotificationType.TESTING_UPDATE, title: `Test report corrected - ${r.requestNumber}`,
      body: `${lab?.name ?? 'The laboratory'} issued a corrected report (version ${version}). The earlier version is still available.`,
      data: destination('/buyer', { tab: 'testing', entityType: 'testing', entityId: id }),
    });
    if (r.sellerId && r.shareResultsWithSeller) {
      await this.notifications.notify({ userId: r.sellerId, type: NotificationType.TESTING_UPDATE, title: 'Shared test results were corrected', body: 'The laboratory corrected the quality test results for your product.', data: destination('/seller', { tab: 'testing', entityType: 'testing', entityId: id }) });
    }
    return this.list(id, labId, 'TESTING_AGENCY');
  }
}
