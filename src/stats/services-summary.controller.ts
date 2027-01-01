import { Controller, Get, UseGuards } from '@nestjs/common';
import { ApprovedUserGuard } from '../common/guards/approved-user.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { ServicesSummaryService } from './services-summary.service';

@Controller('admin/services')
@UseGuards(ApprovedUserGuard, RolesGuard)
@Roles('ADMIN')
export class ServicesSummaryController {
  constructor(private services: ServicesSummaryService) {}
  @Get('summary') summary() { return this.services.summary(); }
}
