import { Module } from '@nestjs/common';
import { MulterModule } from '@nestjs/platform-express';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { s3MulterStorage } from '../common/storage/s3-multer-storage';
import { InstitutionsModule } from '../institutions/institutions.module';
import { InsuranceAdminController, InsuranceController, InsurerController } from './insurance.controller';
import { InsuranceConfigService } from './insurance-config.service';
import { InsuranceCoreService } from './insurance-core.service';
import { InsuranceProductsService } from './insurance-products.service';
import { InsuranceSubjectsService } from './insurance-subjects.service';
import { InsuranceQuotesService } from './insurance-quotes.service';
import { InsurancePoliciesService } from './insurance-policies.service';
import { InsuranceClaimsService } from './insurance-claims.service';
import { InsuranceOverviewService } from './insurance-overview.service';
import { InsuranceJobsService } from './insurance-jobs.service';

@Module({
  imports: [
    InstitutionsModule,
    // Magic-byte checked (JPG/PNG/PDF), 10 MB cap, private bucket, signed links only.
    MulterModule.registerAsync({
      imports: [ConfigModule], inject: [ConfigService],
      useFactory: (config: ConfigService) => ({ storage: s3MulterStorage(config, { folder: 'insurance-documents', filenamePrefix: 'insurance-doc' }), limits: { fileSize: 10 * 1024 * 1024, files: 1 } }),
    }),
  ],
  controllers: [InsuranceAdminController, InsuranceController, InsurerController],
  providers: [InsuranceConfigService, InsuranceCoreService, InsuranceProductsService, InsuranceSubjectsService, InsuranceQuotesService, InsurancePoliciesService, InsuranceClaimsService, InsuranceOverviewService, InsuranceJobsService],
})
export class InsuranceModule {}
