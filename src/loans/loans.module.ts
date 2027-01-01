import { Module } from '@nestjs/common';
import { MulterModule } from '@nestjs/platform-express';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { s3MulterStorage } from '../common/storage/s3-multer-storage';
import { InstitutionsModule } from '../institutions/institutions.module';
import { BankController, LoansAdminController, LoansController, WarehousePledgesController } from './loans.controller';
import { LoanProductsService } from './loan-products.service';
import { LoanApplicationsService } from './loan-applications.service';
import { LoansService } from './loans.service';
import { LoanPledgesService } from './loan-pledges.service';
import { LoanRemindersService } from './loan-reminders.service';

@Module({
  imports: [
    InstitutionsModule,
    // Magic-byte checked (JPG/PNG/PDF), 10 MB cap, private bucket, signed links only.
    MulterModule.registerAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({ storage: s3MulterStorage(config, { folder: 'loan-documents', filenamePrefix: 'loan-doc' }), limits: { fileSize: 10 * 1024 * 1024, files: 1 } }),
    }),
  ],
  controllers: [LoansController, BankController, WarehousePledgesController, LoansAdminController],
  providers: [LoanProductsService, LoanApplicationsService, LoansService, LoanPledgesService, LoanRemindersService],
})
export class LoansModule {}
