import { Controller, Get, Post, Put, Patch, Delete, Param, Body, Query, UseGuards } from '@nestjs/common';
import { QualityService } from './quality.service';
import { LabServicesService } from './lab-services.service';
import {
  CreateMetricDto, UpdateMetricDto, ReviewMetricDto, MergeMetricDto, CreateCropDto, UpdateCropDto, CreateStageDto, UpdateStageDto,
  SetCropMetricsDto, UpsertLabServiceDto, UpdateLabServiceDto,
} from './quality.dto';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { ApprovedUserGuard } from '../common/guards/approved-user.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';

@Controller('quality')
export class QualityController {
  constructor(private readonly quality: QualityService, private readonly labs: LabServicesService) {}

  // ── public catalogue (no prices) ─────────────────────────────────────────
  @Get('crops') crops() { return this.quality.listCrops(); }
  @Get('crops/:slug/metrics') cropMetrics(@Param('slug') slug: string) { return this.quality.cropMetrics(slug); }

  // ── laboratory self-service (TESTING_AGENCY only; carries prices) ────────
  @Get('lab/services') @UseGuards(JwtAuthGuard, RolesGuard) @Roles('TESTING_AGENCY')
  labServices(@CurrentUser('id') id: string) { return this.labs.listMine(id); }

  @Get('lab/catalogue/:slug') @UseGuards(JwtAuthGuard, RolesGuard) @Roles('TESTING_AGENCY')
  labCatalogue(@CurrentUser('id') id: string, @Param('slug') slug: string) { return this.labs.catalogueFor(id, slug); }

  @Put('lab/services') @UseGuards(ApprovedUserGuard, RolesGuard) @Roles('TESTING_AGENCY')
  upsertService(@CurrentUser('id') id: string, @Body() dto: UpsertLabServiceDto) { return this.labs.upsertService(id, dto); }

  @Patch('lab/services/:serviceId') @UseGuards(ApprovedUserGuard, RolesGuard) @Roles('TESTING_AGENCY')
  updateService(@CurrentUser('id') id: string, @Param('serviceId') sid: string, @Body() dto: UpdateLabServiceDto) { return this.labs.updateService(id, sid, dto); }

  @Delete('lab/services/:serviceId') @UseGuards(ApprovedUserGuard, RolesGuard) @Roles('TESTING_AGENCY')
  removeService(@CurrentUser('id') id: string, @Param('serviceId') sid: string) { return this.labs.removeService(id, sid); }

  @Get('lab/metrics') @UseGuards(JwtAuthGuard, RolesGuard) @Roles('TESTING_AGENCY')
  myMetrics(@CurrentUser('id') id: string) { return this.labs.myMetrics(id); }

  @Post('lab/metrics') @UseGuards(ApprovedUserGuard, RolesGuard) @Roles('TESTING_AGENCY')
  submitMetric(@CurrentUser('id') id: string, @Body() dto: CreateMetricDto) { return this.labs.submitMetric(id, dto); }

  @Patch('lab/metrics/:metricId') @UseGuards(ApprovedUserGuard, RolesGuard) @Roles('TESTING_AGENCY')
  amendMetric(@CurrentUser('id') id: string, @Param('metricId') mid: string, @Body() dto: UpdateMetricDto) { return this.labs.amendMetric(id, mid, dto); }

  // ── administrator ────────────────────────────────────────────────────────
  @Get('admin/crops') @UseGuards(JwtAuthGuard, RolesGuard) @Roles('ADMIN')
  adminCrops() { return this.quality.adminCrops(); }

  @Post('admin/crops') @UseGuards(JwtAuthGuard, RolesGuard) @Roles('ADMIN')
  createCrop(@Body() dto: CreateCropDto, @CurrentUser('id') a: string) { return this.quality.createCrop(dto, a); }

  @Patch('admin/crops/:id') @UseGuards(JwtAuthGuard, RolesGuard) @Roles('ADMIN')
  updateCrop(@Param('id') id: string, @Body() dto: UpdateCropDto, @CurrentUser('id') a: string) { return this.quality.updateCrop(id, dto, a); }

  @Post('admin/crops/:id/stages') @UseGuards(JwtAuthGuard, RolesGuard) @Roles('ADMIN')
  createStage(@Param('id') id: string, @Body() dto: CreateStageDto, @CurrentUser('id') a: string) { return this.quality.createStage(id, dto, a); }

  @Patch('admin/stages/:id') @UseGuards(JwtAuthGuard, RolesGuard) @Roles('ADMIN')
  updateStage(@Param('id') id: string, @Body() dto: UpdateStageDto, @CurrentUser('id') a: string) { return this.quality.updateStage(id, dto, a); }

  @Put('admin/crops/:id/metrics') @UseGuards(JwtAuthGuard, RolesGuard) @Roles('ADMIN')
  setCropMetrics(@Param('id') id: string, @Body() dto: SetCropMetricsDto, @CurrentUser('id') a: string) { return this.quality.setCropMetrics(id, dto.metricIds, a); }

  @Get('admin/metrics') @UseGuards(JwtAuthGuard, RolesGuard) @Roles('ADMIN')
  adminMetrics(@Query('status') status?: string) { return this.quality.adminMetrics(status); }

  @Post('admin/metrics') @UseGuards(JwtAuthGuard, RolesGuard) @Roles('ADMIN')
  createMetric(@Body() dto: CreateMetricDto, @CurrentUser('id') a: string) { return this.quality.createMetric(dto, a); }

  @Patch('admin/metrics/:id') @UseGuards(JwtAuthGuard, RolesGuard) @Roles('ADMIN')
  updateMetric(@Param('id') id: string, @Body() dto: UpdateMetricDto, @CurrentUser('id') a: string) { return this.quality.updateMetric(id, dto, a); }

  @Post('admin/metrics/:id/approve') @UseGuards(JwtAuthGuard, RolesGuard) @Roles('ADMIN')
  approve(@Param('id') id: string, @Body() dto: ReviewMetricDto, MergeMetricDto, @CurrentUser('id') a: string) { return this.quality.reviewMetric(id, 'approve', dto, a); }

  @Post('admin/metrics/:id/reject') @UseGuards(JwtAuthGuard, RolesGuard) @Roles('ADMIN')
  reject(@Param('id') id: string, @Body() dto: ReviewMetricDto, MergeMetricDto, @CurrentUser('id') a: string) { return this.quality.reviewMetric(id, 'reject', dto, a); }

  @Post('admin/metrics/:id/request-changes') @UseGuards(JwtAuthGuard, RolesGuard) @Roles('ADMIN')
  requestChanges(@Param('id') id: string, @Body() dto: ReviewMetricDto, MergeMetricDto, @CurrentUser('id') a: string) { return this.quality.reviewMetric(id, 'request-changes', dto, a); }

  @Post('admin/metrics/:id/merge') @UseGuards(JwtAuthGuard, RolesGuard) @Roles('ADMIN')
  merge(@Param('id') id: string, @Body() dto: MergeMetricDto, @CurrentUser('id') a: string) { return this.quality.mergeMetric(id, dto, a); }

  @Post('admin/seed-defaults') @UseGuards(JwtAuthGuard, RolesGuard) @Roles('ADMIN')
  seed(@CurrentUser('id') a: string) { return this.quality.seedDefaults(a); }
}
