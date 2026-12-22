import { Module } from '@nestjs/common';
import { MulterModule } from '@nestjs/platform-express';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { s3MulterStorage } from '../common/storage/s3-multer-storage';
import { InvoiceEvidenceService } from './invoice-evidence.service';
import { OffersService, OrdersService } from './offers.service';
import { OfferMessagesService } from './offer-messages.service';
import { SellerInvoiceService } from './seller-invoice.service';
import { OffersController } from './offers.controller';
import { OrdersController } from './orders.controller';
import { SellerInvoicesController } from './seller-invoices.controller';

@Module({
  imports: [
    // Proof-of-payment files: magic-byte checked (JPG/PNG/PDF), 10 MB cap, private bucket, signed links only.
    MulterModule.registerAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        storage: s3MulterStorage(config, { folder: 'payment-evidence', filenamePrefix: 'payment-proof' }),
        limits: { fileSize: 10 * 1024 * 1024, files: 5 },
      }),
    }),
  ],
  controllers: [OffersController, OrdersController, SellerInvoicesController],
  providers: [OffersService, OrdersService, OfferMessagesService, SellerInvoiceService, InvoiceEvidenceService],
  exports: [OffersService, OrdersService, SellerInvoiceService],
})
export class OffersModule {}
