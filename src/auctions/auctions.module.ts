import { Module } from '@nestjs/common';
import { MulterModule } from '@nestjs/platform-express';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { s3MulterStorage } from '../common/storage/s3-multer-storage';
import { InstitutionsModule } from '../institutions/institutions.module';
import { AuctionAwardsController, AuctionDepositsController, AuctionsAdminController, AuctionsController, LotCertificatesController, QualityCasesController } from './auctions.controller';
import { AuctionConfigService } from './auction-config.service';
import { LotCertificatesService } from './lot-certificates.service';
import { AuctionLiveService } from './auction-live.service';
import { AuctionsService } from './auctions.service';
import { AuctionBiddingService } from './auction-bidding.service';
import { AuctionDepositsService } from './auction-deposits.service';
import { AuctionClosingService } from './auction-closing.service';
import { QualityCasesService } from './quality-cases.service';
import { AuctionJobsService } from './auction-jobs.service';

@Module({
  imports: [
    InstitutionsModule,
    // Deposit proofs and quality evidence: magic-byte checked, 10 MB cap, private bucket, signed links only.
    MulterModule.registerAsync({
      imports: [ConfigModule], inject: [ConfigService],
      useFactory: (config: ConfigService) => ({ storage: s3MulterStorage(config, { folder: 'auction-documents', filenamePrefix: 'auction-doc' }), limits: { fileSize: 10 * 1024 * 1024, files: 1 } }),
    }),
  ],
  // Fixed paths first: AuctionsController ends with /auctions/:id.
  controllers: [AuctionsAdminController, AuctionAwardsController, QualityCasesController, AuctionDepositsController, LotCertificatesController, AuctionsController],
  providers: [AuctionConfigService, LotCertificatesService, AuctionLiveService, AuctionsService, AuctionBiddingService, AuctionDepositsService, AuctionClosingService, QualityCasesService, AuctionJobsService],
})
export class AuctionsModule {
  constructor(live: AuctionLiveService, auctions: AuctionsService) { live.load = (id) => auctions.snapshotById(id); }
}
