import { Module } from '@nestjs/common';
import { RiceAdminController, RiceController } from './rice.controller';
import { RiceClaudeService } from './rice-claude.service';
import { RiceConfigService } from './rice-config.service';
import { RiceService } from './rice.service';

@Module({ controllers: [RiceAdminController, RiceController], providers: [RiceClaudeService, RiceConfigService, RiceService] })
export class RiceModule {}
