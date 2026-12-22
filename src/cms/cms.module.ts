import { Module } from '@nestjs/common';
import { CmsService } from './cms.service';
import { PublicCmsController, CmsAdminController } from './cms.controller';

@Module({
  controllers: [PublicCmsController, CmsAdminController],
  providers: [CmsService],
})
export class CmsModule {}
