import { Controller, Get, Put, Post, Param, Body, UseGuards, Header } from '@nestjs/common';
import { CmsService, SaveDraftDto, PublishDto } from './cms.service';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';

// PUBLIC: published website text, read-only, no login. Serves published content only (see CmsService).
// Cached for a minute so a busy home page costs the database almost nothing; a change appears within that minute.
@Controller('public/cms')
export class PublicCmsController {
  constructor(private readonly cms: CmsService) {}

  // GET /public/cms/bundle - every published page in one call: { pages: { home: { "hero.title": "..." }, ... } }
  @Get('bundle')
  @Header('Cache-Control', 'public, max-age=60, stale-while-revalidate=300')
  bundle() {
    return this.cms.publishedBundle();
  }

  // GET /public/cms/pages/:key - one published page ({ key, content: {} } when nothing is published; 404 for an unknown key)
  @Get('pages/:key')
  @Header('Cache-Control', 'public, max-age=60, stale-while-revalidate=300')
  page(@Param('key') key: string) {
    return this.cms.publishedPage(key);
  }
}

// ADMIN ONLY (not moderators): edit, preview, publish, history and restore. Every write is audited.
@Controller('cms/admin')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('ADMIN')
export class CmsAdminController {
  constructor(private readonly cms: CmsService) {}

  @Get('pages')
  list() { return this.cms.listPages(); }

  @Get('pages/:key')
  page(@Param('key') key: string) { return this.cms.getPage(key); }

  @Get('pages/:key/preview')
  preview(@Param('key') key: string) { return this.cms.preview(key); }

  @Put('pages/:key/draft')
  saveDraft(@Param('key') key: string, @CurrentUser('id') adminId: string, @Body() dto: SaveDraftDto) {
    return this.cms.saveDraft(key, adminId, dto);
  }

  @Get('pages/:key/revisions')
  revisions(@Param('key') key: string) { return this.cms.revisions(key); }

  @Get('pages/:key/revisions/:revisionId')
  revision(@Param('key') key: string, @Param('revisionId') revisionId: string) { return this.cms.revision(key, revisionId); }

  @Post('pages/:key/publish')
  publish(@Param('key') key: string, @CurrentUser('id') adminId: string, @Body() dto: PublishDto) {
    return this.cms.publish(key, adminId, dto);
  }

  @Post('pages/:key/restore/:revisionId')
  restore(@Param('key') key: string, @Param('revisionId') revisionId: string, @CurrentUser('id') adminId: string) {
    return this.cms.restore(key, adminId, revisionId);
  }
}
