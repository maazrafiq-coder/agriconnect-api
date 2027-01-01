import { BadRequestException, Body, Controller, Delete, Get, Headers, Param, ParseUUIDPipe, Post, Put, Query, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common';
import { isUUID } from 'class-validator';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApprovedUserGuard, RequireApproved } from '../common/guards/approved-user.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { RiceConfigService } from './rice-config.service';
import { MAX_IMAGE_BYTES, ReportFormat, RiceService } from './rice.service';
import { CreateRiceScanDto, LinkRiceScanDto, RiceConfigDto } from './rice.dto';

const cleanKey = (k?: string) => (k && /^[A-Za-z0-9_-]{8,100}$/.test(k) ? k : undefined);
const readFormat = (f?: string): ReportFormat | undefined => { if (!f) return undefined; if (f !== 'pdf' && f !== 'xlsx') throw new BadRequestException('Choose pdf or xlsx.'); return f; };
const readIds = (v?: string) => { const ids = String(v ?? '').split(',').filter(Boolean); if (!ids.every((x) => isUUID(x))) throw new BadRequestException('These scans could not be read.'); return ids; };
const Id = (name = 'id') => Param(name, new ParseUUIDPipe());

// Settings and totals only: administrators have no route to a user's photo.
@Controller('rice-scans/admin')
@UseGuards(ApprovedUserGuard, RolesGuard)
@Roles('ADMIN')
export class RiceAdminController {
  constructor(private rice: RiceService, private config: RiceConfigService) {}
  @Get('overview') overview() { return this.rice.overview(); }
  @Get('config') getConfig() { return this.config.forAdmin(); }
  @Put('config') saveConfig(@CurrentUser('id') id: string, @Body() dto: RiceConfigDto) { return this.config.save(dto, id); }
}

// Any approved user. Ownership is checked in the service.
@Controller('rice-scans')
export class RiceController {
  constructor(private rice: RiceService, private config: RiceConfigService) {}

  @Get('info') info() { return this.config.info(); }
  @Get('my') @RequireApproved() list(@CurrentUser('id') uid: string, @Query('page') page?: string) { return this.rice.list(uid, Math.max(1, Math.floor(Number(page)) || 1)); }
  @Get('link-options') @RequireApproved() options(@CurrentUser('id') uid: string) { return this.rice.linkOptions(uid); }
  @Get('compare') @RequireApproved() compare(@CurrentUser('id') uid: string, @Query('ids') ids?: string, @Query('format') format?: string) { return this.rice.compare(uid, readIds(ids), readFormat(format)); }
  @Get('for/listing/:id') @RequireApproved() forListing(@CurrentUser('id') uid: string, @Id() id: string) { return this.rice.shownOn(uid, { productId: id }); }
  @Get('for/auction/:id') @RequireApproved() forAuction(@CurrentUser('id') uid: string, @Id() id: string) { return this.rice.shownOn(uid, { auctionId: id }); }

  // Kept in memory: the bytes are checked and cleaned before anything is stored.
  @Post() @RequireApproved() @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_IMAGE_BYTES, files: 1, fieldSize: 200_000 } }))
  create(@CurrentUser('id') uid: string, @Body() dto: CreateRiceScanDto, @UploadedFile() file: any, @Headers('idempotency-key') key?: string) { return this.rice.create(uid, dto, file, cleanKey(key)); }

  @Delete('links/:id') @RequireApproved() unlink(@CurrentUser('id') uid: string, @Id() id: string) { return this.rice.unlink(uid, id); }
  @Get(':id') @RequireApproved() get(@CurrentUser('id') uid: string, @Id() id: string) { return this.rice.get(uid, id); }
  @Get(':id/image') @RequireApproved() image(@CurrentUser('id') uid: string, @Id() id: string) { return this.rice.imageUrl(uid, id); }
  @Delete(':id/image') @RequireApproved() deleteImage(@CurrentUser('id') uid: string, @Id() id: string) { return this.rice.deleteImage(uid, id); }
  @Get(':id/report') @RequireApproved() report(@CurrentUser('id') uid: string, @Id() id: string, @Query('format') format?: string) { return this.rice.report(uid, id, readFormat(format) ?? 'pdf'); }
  @Post(':id/links') @RequireApproved() link(@CurrentUser('id') uid: string, @Id() id: string, @Body() dto: LinkRiceScanDto) { return this.rice.link(uid, id, dto); }
}
