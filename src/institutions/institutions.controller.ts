import { Body, Controller, Delete, Get, Param, Patch, Post, Put, Query, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { InstitutionStatus } from '@prisma/client';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { ApprovedUserGuard } from '../common/guards/approved-user.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { InstitutionsService } from './institutions.service';
import { AddMemberDto, DecideInstitutionDto, DocumentDto, ReviewDocumentDto, SaveInstitutionDto, UpdateMemberDto } from './institutions.dto';

// The caller's own bank or insurance company. The service checks membership and, for changes, the manager role.
@Controller('institutions')
export class InstitutionsController {
  constructor(private readonly institutions: InstitutionsService) {}

  @Get('my') @UseGuards(JwtAuthGuard, RolesGuard) @Roles('BANK', 'INSURANCE')
  mine(@CurrentUser('id') userId: string) { return this.institutions.mine(userId); }

  @Post('my') @UseGuards(ApprovedUserGuard, RolesGuard) @Roles('BANK', 'INSURANCE')
  create(@CurrentUser() user: { id: string; role: string }, @Body() dto: SaveInstitutionDto) { return this.institutions.create(user.id, user.role, dto); }

  @Put('my') @UseGuards(ApprovedUserGuard, RolesGuard) @Roles('BANK', 'INSURANCE')
  update(@CurrentUser('id') userId: string, @Body() dto: SaveInstitutionDto) { return this.institutions.update(userId, dto); }

  @Post('my/submit') @UseGuards(ApprovedUserGuard, RolesGuard) @Roles('BANK', 'INSURANCE')
  submit(@CurrentUser('id') userId: string) { return this.institutions.submit(userId); }

  @Post('my/documents') @UseGuards(ApprovedUserGuard, RolesGuard) @Roles('BANK', 'INSURANCE') @UseInterceptors(FileInterceptor('file'))
  addDocument(@CurrentUser('id') userId: string, @Body() dto: DocumentDto, @UploadedFile() file: any) { return this.institutions.addDocument(userId, dto, file); }

  @Delete('my/documents/:docId') @UseGuards(ApprovedUserGuard, RolesGuard) @Roles('BANK', 'INSURANCE')
  removeDocument(@CurrentUser('id') userId: string, @Param('docId') docId: string) { return this.institutions.removeDocument(userId, docId); }

  @Post('my/members') @UseGuards(ApprovedUserGuard, RolesGuard) @Roles('BANK', 'INSURANCE')
  addMember(@CurrentUser('id') userId: string, @Body() dto: AddMemberDto) { return this.institutions.addMember(userId, dto); }

  @Patch('my/members/:memberId') @UseGuards(ApprovedUserGuard, RolesGuard) @Roles('BANK', 'INSURANCE')
  updateMember(@CurrentUser('id') userId: string, @Param('memberId') memberId: string, @Body() dto: UpdateMemberDto) { return this.institutions.updateMember(userId, memberId, dto); }

  // GET /institutions/documents/:docId/url - own staff, or an admin
  @Get('documents/:docId/url') @UseGuards(JwtAuthGuard, RolesGuard) @Roles('BANK', 'INSURANCE', 'ADMIN')
  documentUrl(@CurrentUser() user: { id: string; role: string }, @Param('docId') docId: string) { return this.institutions.documentUrl(user, docId); }
}

@Controller('institutions/admin')
@UseGuards(ApprovedUserGuard, RolesGuard)
@Roles('ADMIN')
export class InstitutionsAdminController {
  constructor(private readonly institutions: InstitutionsService) {}

  @Get('list')
  list(@Query('status') status?: string) { return this.institutions.adminList(status && status in InstitutionStatus ? (status as InstitutionStatus) : undefined); }

  @Get(':id')
  get(@Param('id') id: string) { return this.institutions.adminGet(id); }

  @Post(':id/decision')
  decide(@CurrentUser('id') adminId: string, @Param('id') id: string, @Body() dto: DecideInstitutionDto) { return this.institutions.adminDecide(adminId, id, dto); }

  @Put(':id/licence')
  renew(@CurrentUser('id') adminId: string, @Param('id') id: string, @Body('licenceExpiresAt') date: string) { return this.institutions.adminRenewLicence(adminId, id, date); }

  @Patch('documents/:docId')
  reviewDocument(@CurrentUser('id') adminId: string, @Param('docId') docId: string, @Body() dto: ReviewDocumentDto) { return this.institutions.adminReviewDocument(adminId, docId, dto); }
}
