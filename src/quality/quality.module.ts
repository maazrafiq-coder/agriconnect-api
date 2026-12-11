import { Module } from '@nestjs/common';
import { QualityController } from './quality.controller';
import { QualityService } from './quality.service';
import { LabServicesService } from './lab-services.service';

@Module({ controllers: [QualityController], providers: [QualityService, LabServicesService], exports: [QualityService] })
export class QualityModule {}
