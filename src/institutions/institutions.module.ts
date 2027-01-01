import { Module } from '@nestjs/common';
import { MulterModule } from '@nestjs/platform-express';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { s3MulterStorage } from '../common/storage/s3-multer-storage';
import { InstitutionsAdminController, InstitutionsController } from './institutions.controller';
import { InstitutionsService } from './institutions.service';

@Module({
  imports: [
    // Magic-byte checked (JPG/PNG/PDF), 10 MB cap, private bucket, signed links only.
    MulterModule.registerAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        storage: s3MulterStorage(config, { folder: 'institutions', filenamePrefix: 'institution-doc' }),
        limits: { fileSize: 10 * 1024 * 1024, files: 1 },
      }),
    }),
  ],
  // Admin first: its literal paths must win over any parameter route.
  controllers: [InstitutionsAdminController, InstitutionsController],
  providers: [InstitutionsService],
  exports: [InstitutionsService],
})
export class InstitutionsModule {}
