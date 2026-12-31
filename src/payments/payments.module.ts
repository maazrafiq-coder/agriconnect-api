import { Module } from '@nestjs/common';
import { MulterModule } from '@nestjs/platform-express';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { s3MulterStorage } from '../common/storage/s3-multer-storage';
import { PaymentProofsController } from './payment-proofs.controller';
import { PaymentProofService } from './payment-proof.service';

@Module({
  imports: [
    // Magic-byte checked (JPG/PNG/PDF), 10 MB cap, private bucket, signed links only.
    MulterModule.registerAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        storage: s3MulterStorage(config, { folder: 'payment-evidence', filenamePrefix: 'payment-proof' }),
        limits: { fileSize: 10 * 1024 * 1024, files: 5 },
      }),
    }),
  ],
  controllers: [PaymentProofsController],
  providers: [PaymentProofService],
})
export class PaymentsModule {}
