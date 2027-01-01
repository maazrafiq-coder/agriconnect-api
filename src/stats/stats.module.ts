import { Module } from '@nestjs/common';
import { StatsController } from './stats.controller';
import { ServicesSummaryController } from './services-summary.controller';
import { ServicesSummaryService } from './services-summary.service';

@Module({ controllers: [StatsController, ServicesSummaryController], providers: [ServicesSummaryService] })
export class StatsModule {}
